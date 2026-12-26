// The HTML document itself is the first completed step. Its styles also
// render the React launch screen before any external stylesheets arrive.
export const openingStyles = `<style>
body{margin:0;min-width:320px;background:#fffbff}
.arena-opening{min-height:100vh;min-height:100dvh;display:grid;place-content:center;justify-items:center;gap:26px;text-align:center;font:14px/1.5 system-ui,sans-serif;color:#534f5b}
.arena-opening.embedded{width:100%;min-width:0;min-height:75dvh}
.arena-opening strong{font-size:23px;letter-spacing:-.5px;font-weight:650;color:#27232c;display:flex;align-items:center;gap:12px;position:relative}
.arena-opening strong::before{content:"";background:#6750a4;border-radius:12px;width:42px;height:42px}
.arena-opening strong::after{position:absolute;content:"";width:15px;height:15px;border:2px solid white;transform:translate(12px,-4px) scaleY(.55) rotate(45deg);border-radius:3px;box-shadow:4px 4px #6750a4,6px 6px white,10px 10px #6750a4,12px 12px white;box-sizing:content-box}
.arena-meter{width:min(312px,calc(100vw - 48px));max-width:100%;display:grid;gap:11px}
.embedded .arena-meter{width:min(312px,calc(100vw - 126px))}
.arena-meter .row{display:flex;gap:12px;align-items:baseline;justify-content:space-between;text-align:left;font-weight:500}
.arena-meter .count{font-variant-numeric:tabular-nums;white-space:nowrap;color:#6750a4;font-weight:600}
.arena-meter .track{display:flex;gap:4px;height:6px}
.arena-meter .track i{flex:1;background:#e8def8;border-radius:4px}
.arena-meter .track .done{background:#6750a4}
.arena-opening .again{animation:arena-show 0s 3s both;min-height:40px}
.arena-opening a{color:#6750a4;display:inline-block;padding:8px 20px;border:1px solid #79747e;border-radius:8px;font-weight:600;text-decoration:none}
.arena-opening a:hover{background:#f2ecfa}
.arena-opening .member{display:none}
@keyframes arena-show{from{visibility:hidden}to{visibility:visible}}
</style>`;

// This small style is enabled together with the authenticated preload
// hints. No executable inline script is needed to personalize the entry.
export const memberStyle = `<style>.arena-opening .member{display:grid}.arena-opening .guest{display:none}</style>`;

function meter(total: number, scope: string) {
  return `<div class="arena-meter ${scope}">
    <div class="row"><span>正在加载界面</span><span class="count">1 / ${total}</span></div>
    <div class="track" role="progressbar" aria-label="启动进度" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="1"><i class="done"></i>${'<i></i>'.repeat(total - 1)}</div>
  </div>`;
}
export const openingPage = `<main class="arena-opening" role="status">
  <strong>GKD Arena</strong>${meter(2, 'guest')}${meter(6, 'member')}
  <div class="again"><a href="">重新加载</a></div>
  <noscript>请启用 JavaScript 后重新打开页面。</noscript>
</main>`;
