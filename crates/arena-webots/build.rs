use std::{env, path::PathBuf, process::Command};
fn main() {
    println!("cargo:rerun-if-env-changed=WEBOTS_HOME");
    let home = env::var_os("WEBOTS_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let output = Command::new("sh")
                .args(["-c", "command -v webots"])
                .output()
                .expect("locate Webots");
            let executable = PathBuf::from(String::from_utf8(output.stdout).unwrap().trim());
            executable
                .canonicalize()
                .expect("Webots is required to build arena-webots; set WEBOTS_HOME")
                .parent()
                .unwrap()
                .to_owned()
        });
    let library = home.join("lib/controller");
    assert!(
        library.join("libController.so").is_file(),
        "missing Webots C API library: {}",
        library.display()
    );
    println!("cargo:rustc-link-search=native={}", library.display());
    println!("cargo:rustc-link-lib=dylib=Controller");
    println!("cargo:rustc-link-arg=-Wl,-rpath,{}", library.display());
}
