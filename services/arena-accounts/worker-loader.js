// A same-origin worker response carries its own CSP. No network access is
// needed here. The matching, signed-in page supplies the module on a private
// port, including for workers created by the physics and navigation workers.
(() => {
  const [, name, expected] = /^\/site-app\/arena-init-(mujoco|navigation|planner)-([a-f0-9]{64})\.js$/.exec(self.location.pathname);
  const {port1, port2} = new MessageChannel();
  const pending = [];
  self.onmessage = event => pending.push(event);
  port1.onmessage = async ({data}) => {
    port1.close();
    let url;
    try {
      if (data.error) throw Error(data.error);
      const hash = await crypto.subtle.digest('SHA-256', data.bytes);
      const actual = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
      if (actual !== expected) throw Error('仿真程序校验失败，请重新打开项目。');
      url = URL.createObjectURL(new Blob([data.bytes], {type:'text/javascript'}));
      self.onmessage = null;
      if (name === 'planner') await import(url);
      else importScripts(url);
      for (const event of pending) self.onmessage(event);
    } catch (error) {
      const message = error.message || '仿真程序无法启动。';
      self.postMessage(name === 'mujoco' ? {type:'error',error:message} : {type:'failure',message});
      self.close();
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };
  self.postMessage({type:'engine-module', name, port:port2}, [port2]);
})();
