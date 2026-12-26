//! Lossless runtime-only batching for plain generated visual OBJ chunks.
//! Authoring DEF names remain in the source PROTO; runtime mappings live beside the derivative.
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fmt::Write as _,
    path::{Path, PathBuf},
};

#[derive(Debug)]
struct Token<'a> {
    value: &'a str,
    start: usize,
    end: usize,
}
fn tokens(text: &str) -> Vec<Token<'_>> {
    let bytes = text.as_bytes();
    let mut result = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_whitespace() || bytes[i] == b',' {
            i += 1;
            continue;
        }
        if bytes[i] == b'#' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        let start = i;
        if bytes[i] == b'"' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' {
                    i = (i + 2).min(bytes.len());
                } else if bytes[i] == b'"' {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
        } else if b"{}[]".contains(&bytes[i]) {
            i += 1;
        } else {
            while i < bytes.len()
                && !bytes[i].is_ascii_whitespace()
                && !b"{},[]#".contains(&bytes[i])
            {
                i += 1;
            }
        }
        result.push(Token {
            value: &text[start..i],
            start,
            end: i,
        });
    }
    result
}
fn close(ts: &[Token<'_>], start: usize, left: &str, right: &str) -> Option<usize> {
    let mut depth = 0;
    for (i, t) in ts.iter().enumerate().skip(start) {
        if t.value == left {
            depth += 1;
        }
        if t.value == right {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
    }
    None
}
struct Shape {
    start: usize,
    end: usize,
    name: String,
    part: String,
    signature: Vec<String>,
    url: String,
}
fn shape(ts: &[Token<'_>], i: usize) -> Option<Shape> {
    let v = |n: usize| ts.get(n).map(|t| t.value);
    if v(i) != Some("DEF") || v(i + 2) != Some("Shape") || v(i + 3) != Some("{") {
        return None;
    }
    let name = v(i + 1)?;
    let (part, index) = name.strip_suffix("_VISUAL")?.rsplit_once('_')?;
    if index.is_empty() || !index.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if v(i + 4) != Some("castShadows")
        || v(i + 5) != Some("FALSE")
        || v(i + 6) != Some("appearance")
        || v(i + 7) != Some("PBRAppearance")
        || v(i + 8) != Some("{")
    {
        return None;
    }
    let a = close(ts, i + 8, "{", "}")?;
    // Only static numeric PBR fields: no DEF/USE, textures, IS bindings or nested nodes.
    if ts[i + 9..a]
        .iter()
        .any(|t| matches!(t.value, "DEF" | "USE" | "IS" | "{" | "["))
    {
        return None;
    }
    if v(a + 1) != Some("geometry")
        || v(a + 2) != Some("Mesh")
        || v(a + 3) != Some("{")
        || v(a + 4) != Some("url")
        || v(a + 5) != Some("[")
        || v(a + 7) != Some("]")
        || v(a + 8) != Some("}")
        || v(a + 9) != Some("}")
    {
        return None;
    }
    let url: String = serde_json::from_str(v(a + 6)?).ok()?;
    if Path::new(&url).extension()?.to_str()? != "obj" || url.contains("://") {
        return None;
    }
    Some(Shape {
        start: i,
        end: a + 10,
        name: name.into(),
        part: part.into(),
        signature: ts[i + 4..=a].iter().map(|t| t.value.to_owned()).collect(),
        url,
    })
}
// Heavy's display LOD wraps anonymous Shapes in a named Group. Normalize only
// our generated chunk filenames; arbitrary user Shapes retain their import policy.
fn display_shape(ts: &[Token<'_>], i: usize) -> Option<Shape> {
    if ts.get(i)?.value != "Shape"
        || ts.get(i + 1)?.value != "{"
        || (i >= 2 && ts[i - 2].value == "DEF")
    {
        return None;
    }
    let end = close(ts, i + 1, "{", "}")? + 1;
    let mut normalized = vec![
        Token {
            value: "DEF",
            start: ts[i].start,
            end: ts[i].start,
        },
        Token {
            value: "DISPLAY_0_VISUAL",
            start: ts[i].start,
            end: ts[i].start,
        },
    ];
    normalized.extend(ts[i..end].iter().map(|t| Token {
        value: t.value,
        start: t.start,
        end: t.end,
    }));
    let mut result = shape(&normalized, 0)?;
    let stem = Path::new(&result.url).file_stem()?.to_str()?;
    let (part, index) = stem.rsplit_once("-display-")?;
    if part.is_empty() || index.is_empty() || !index.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    result.name = format!("ARENA_DISPLAY_{}_{}_VISUAL", part.to_uppercase(), index);
    result.part = part.into();
    result.start = i;
    result.end = end;
    Some(result)
}
fn visual_shape(ts: &[Token<'_>], i: usize) -> Option<Shape> {
    shape(ts, i).or_else(|| display_shape(ts, i))
}
// Accept only the lossless indexed v/f format produced by our importer. Unsupported OBJ
// features keep the original Shapes; silently discarding UVs/normals/materials is forbidden.
fn merge(paths: &[PathBuf]) -> Result<(String, usize, usize, usize)> {
    let mut out = String::from(
        "# Runtime visual mesh: original positions/faces, explicit flat face normals\n",
    );
    let (mut offset, mut triangles) = (0, 0);
    let mut normals = HashMap::<[i64; 3], usize>::new();
    let mut render_vertices = HashSet::new();
    for path in paths {
        let text = std::fs::read_to_string(path)?;
        let mut points = Vec::<[f64; 3]>::new();
        let mut faces = Vec::<[usize; 3]>::new();
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let fields: Vec<_> = line.split_whitespace().collect();
            match fields[0] {
                "v" => {
                    ensure!(fields.len() == 4, "unsupported vertex");
                    let point = [fields[1].parse()?, fields[2].parse()?, fields[3].parse()?];
                    ensure!(point.into_iter().all(f64::is_finite), "non-finite vertex");
                    points.push(point);
                    writeln!(out, "{line}")?;
                }
                "f" => {
                    ensure!(
                        fields.len() == 4,
                        "only triangular indexed meshes are batched"
                    );
                    faces.push([
                        fields[1].parse().context("unsupported OBJ index")?,
                        fields[2].parse()?,
                        fields[3].parse()?,
                    ]);
                }
                _ => anyhow::bail!("unsupported OBJ attribute"),
            }
        }
        for face in faces {
            ensure!(
                face.iter().all(|&v| v > 0 && v <= points.len()),
                "OBJ index out of range"
            );
            let [a, b, c] = face.map(|v| points[v - 1]);
            let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let cross = [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ];
            let length = cross.iter().map(|v| v * v).sum::<f64>().sqrt();
            let normal = if length > 0. {
                cross.map(|v| v / length)
            } else {
                [0., 0., 1.]
            };
            // Equivalent coplanar directions share a normal (precision < 1e-9), but
            // corners never average directions across adjacent faces.
            let key = normal.map(|v| (v * 1e9).round() as i64);
            let id = if let Some(&id) = normals.get(&key) {
                id
            } else {
                let id = normals.len() + 1;
                normals.insert(key, id);
                writeln!(out, "vn {} {} {}", normal[0], normal[1], normal[2])?;
                id
            };
            out.push('f');
            for index in face {
                write!(out, " {}//{}", index + offset, id)?;
                render_vertices.insert((index + offset, id));
            }
            out.push('\n');
            triangles += 1;
        }
        offset += points.len();
    }
    Ok((out, offset, triangles, render_vertices.len()))
}
fn absolute_url(source: &Path, url: &str) -> Result<String> {
    if url.contains("://") || Path::new(url).is_absolute() {
        return Ok(url.into());
    }
    Ok(source
        .parent()
        .context("PROTO parent missing")?
        .join(url)
        .to_string_lossy()
        .into_owned())
}
// A camera or a reference to an external scene can make visual geometry
// observable even when Webots runs without a window.
pub fn sensor_free(text: &str) -> bool {
    !text.contains("%{")
        && !text.contains("%<")
        && !tokens(text).iter().any(|t| {
            matches!(
                t.value,
                "EXTERNPROTO"
                    | "Camera"
                    | "Lidar"
                    | "RangeFinder"
                    | "Radar"
                    | "LightSensor"
                    | "Display"
                    | "DistanceSensor"
                    | "USE"
                    | "IMPORT"
                    | "EXPORT"
            )
        })
}

// The generated CAD instances contain one display-only Shape in a Pose.
// Reject other fields and nested objects so edits can never discard a joint,
// device, or Solid. The first version used an anonymous Shape.
fn display_pose_end(ts: &[Token<'_>], i: usize) -> Option<usize> {
    let at = |n: usize| ts.get(n).map(|t| t.value);
    if at(i)? != "DEF" || at(i + 2)? != "Pose" || at(i + 3)? != "{" {
        return None;
    }
    let id = at(i + 1)?
        .strip_prefix("INSTANCE_")?
        .strip_suffix("_VISUAL")?;
    id.parse::<u64>().ok()?;
    let mut n = i + 4;
    while matches!(at(n)?, "translation" | "rotation") {
        let end = n + if at(n)? == "translation" { 4 } else { 5 };
        for value in ts.get(n + 1..end)? {
            value.value.parse::<f64>().ok()?;
        }
        n = end;
    }
    if at(n)? != "children" || at(n + 1)? != "[" {
        return None;
    }
    n += 2;
    if at(n)? == "DEF" && at(n + 1)?.ends_with("_visual") {
        n += 2;
    }
    if at(n)? != "Shape" || at(n + 1)? != "{" {
        return None;
    }
    let end = close(ts, n + 1, "{", "}")?;
    if at(end + 1)? != "]" || at(end + 2)? != "}" {
        return None;
    }
    // Reuse the strict PBR + Mesh grammar for the inner Shape.
    let mut inner = vec![
        Token {
            value: "DEF",
            start: 0,
            end: 0,
        },
        Token {
            value: "BODY_0_VISUAL",
            start: 0,
            end: 0,
        },
    ];
    inner.extend(ts[n..=end].iter().map(|t| Token {
        value: t.value,
        start: t.start,
        end: t.end,
    }));
    let visual = shape(&inner, 0)?;
    (visual.end == inner.len() && visual.url.ends_with("-display.obj")).then_some(end + 3)
}

pub fn prepare(source: &Path, directory: &Path, omit_visuals: bool) -> Result<PathBuf> {
    let text = std::fs::read_to_string(source)?;
    // Templates/external libraries can reference authoring DEFs dynamically; leave them alone.
    if text.contains("%{") || text.contains("%<") {
        return Ok(source.into());
    }
    let ts = tokens(&text);
    if ts.iter().any(|t| t.value == "EXTERNPROTO") {
        return Ok(source.into());
    }
    let used: BTreeSet<_> = ts
        .windows(2)
        .filter(|w| w[0].value == "USE")
        .map(|w| w[1].value)
        .collect();
    let omit_visuals = omit_visuals && sensor_free(&text);
    let mut omitted = 0usize;
    let (mut edits, mut batches) = (Vec::new(), Vec::new());
    let mut mesh_cache = HashMap::new();
    let mut i = 0;
    while i < ts.len() {
        // Collision geometry is never eligible, even if it contains authoring-like DEFs.
        if ts[i].value == "boundingObject" {
            let node = i + 1 + usize::from(ts.get(i + 1).is_some_and(|t| t.value == "DEF")) * 2;
            if ts.get(node + 1).is_some_and(|t| t.value == "{") {
                i = close(&ts, node + 1, "{", "}").context("unclosed boundingObject")? + 1;
                continue;
            }
        }
        if omit_visuals
            && ts[i].value == "DEF"
            && let Some(end) = shape(&ts, i)
                .map(|s| s.end)
                .or_else(|| display_pose_end(&ts, i))
        {
            edits.push((ts[i].start, ts[end - 1].end, String::new()));
            omitted += 1;
            i = end;
            continue;
        }
        let Some(first) = visual_shape(&ts, i) else {
            i += 1;
            continue;
        };
        let mut group = vec![first];
        while let Some(next) = visual_shape(&ts, group.last().unwrap().end) {
            if next.part != group[0].part || next.signature != group[0].signature {
                break;
            }
            group.push(next);
        }
        // Account for normal splits, not merely OBJ position count. Prepare each source
        // once: retrying oversized groups would repeatedly recompute millions of normals.
        let mut rendered = 0usize;
        let mut take = 0;
        for item in &group {
            let path = source.parent().unwrap().join(&item.url);
            let value = mesh_cache
                .entry(path.clone())
                .or_insert_with(|| merge(&[path]).ok());
            let count = value.as_ref().map_or(100_001, |v| v.3);
            if take > 0 && rendered.saturating_add(count) > 100_000 {
                break;
            }
            rendered = rendered.saturating_add(count);
            take += 1;
        }
        group.truncate(take);
        i = group.last().unwrap().end;
        if group.iter().any(|s| used.contains(s.name.as_str())) {
            continue;
        }
        let mut out = String::new();
        let (mut vertices, mut triangles, mut normals, mut render_vertices) = (0, 0, 0, 0);
        let mut supported = true;
        for item in &group {
            let path = source.parent().unwrap().join(&item.url);
            let Some((text, vcount, tcount, rcount)) = mesh_cache[&path].as_ref() else {
                supported = false;
                break;
            };
            let mut ncount = 0;
            for line in text.lines() {
                if line.starts_with("vn ") {
                    ncount += 1;
                }
                if let Some(face) = line.strip_prefix("f ") {
                    out.push('f');
                    for index in face.split_whitespace() {
                        let (v, n) = index.split_once("//").context("missing generated normal")?;
                        write!(
                            out,
                            " {}//{}",
                            v.parse::<usize>()? + vertices,
                            n.parse::<usize>()? + normals
                        )?;
                    }
                    out.push('\n');
                } else {
                    writeln!(out, "{line}")?;
                }
            }
            vertices += vcount;
            triangles += tcount;
            render_vertices += rcount;
            normals += ncount;
        }
        if !supported {
            continue;
        }
        let obj = out;
        std::fs::create_dir_all(directory)?;
        let target = directory
            .canonicalize()?
            .join(format!("batch-{}.obj", batches.len()));
        std::fs::write(&target, obj)?;
        let first = &group[0];
        let shape_text = format!(
            "DEF {} Shape {{ {} geometry Mesh {{ url [ {} ] }} }}",
            first.name,
            first.signature.join(" "),
            serde_json::to_string(&target.to_string_lossy())?
        );
        edits.push((
            ts[first.start].start,
            ts[group.last().unwrap().end - 1].end,
            shape_text,
        ));
        batches.push(json!({"part":first.part,"shapes":group.iter().map(|s| &s.name).collect::<Vec<_>>(),"source_meshes":group.iter().map(|s| &s.url).collect::<Vec<_>>(),"mesh":target,"vertices":vertices,"render_vertices":render_vertices,"triangles":triangles,"normal_policy":"flat"}));
    }
    if batches.is_empty() && omitted == 0 {
        return Ok(source.into());
    }
    // The derivative lives in a new directory. Rebase retained texture/mesh URLs without
    // changing the source file or any fields outside URL strings and merged visual Shapes.
    for (i, t) in ts.iter().enumerate() {
        if t.value != "url" || ts.get(i + 1).is_none_or(|v| v.value != "[") {
            continue;
        }
        let end = close(&ts, i + 1, "[", "]").context("unclosed URL list")?;
        for item in &ts[i + 2..end] {
            if edits
                .iter()
                .any(|(a, b, _)| item.start >= *a && item.end <= *b)
            {
                continue;
            }
            if let Ok(url) = serde_json::from_str::<String>(item.value) {
                edits.push((
                    item.start,
                    item.end,
                    serde_json::to_string(&absolute_url(source, &url)?)?,
                ));
            }
        }
    }
    edits.sort_by_key(|(start, _, _)| *start);
    let mut optimized = String::new();
    let mut cursor = 0;
    for (start, end, replacement) in edits {
        optimized.push_str(&text[cursor..start]);
        optimized.push_str(&replacement);
        cursor = end;
    }
    optimized.push_str(&text[cursor..]);
    std::fs::create_dir_all(directory)?;
    let target = directory.join(source.file_name().context("PROTO filename missing")?);
    std::fs::write(&target, optimized)?;
    let removed: usize = batches
        .iter()
        .map(|b| b["shapes"].as_array().unwrap().len() - 1)
        .sum();
    std::fs::write(
        directory.join("batches.json"),
        serde_json::to_vec_pretty(
            &json!({"source":source,"prototype":target,"removed_shapes":removed,"omitted_visuals":omitted,"batches":batches}),
        )?,
    )?;
    tracing::info!(source=%source.display(), batches=batches.len(), omitted_visuals=omitted, removed_shapes=removed,"runtime visual meshes batched");
    Ok(target)
}

#[cfg(test)]
mod tests;
