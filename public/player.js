let libraryPromise;
async function hlsLibrary() {
  if (window.Hls) return window.Hls;
  if (!libraryPromise) libraryPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script'); script.src = '/vendor/hls.min.js';
    script.onload = () => window.Hls ? resolve(window.Hls) : reject(new Error('HLS library unavailable.'));
    script.onerror = () => reject(new Error('This browser needs the local HLS player library. See the camera setup instructions.'));
    document.head.append(script);
  }).catch(error => { libraryPromise = undefined; throw error; });
  return libraryPromise;
}
export function startPlayer(video, url, update) {
  let hls, destroyed = false, lastTime = -1, lastFrameAt = Date.now(), startup, watchdog;
  const cleanups = [];
  function on(name, listener) { video.addEventListener(name, listener); cleanups.push(() => video.removeEventListener(name, listener)); }
  const controller = {
    destroy() {
      if (destroyed) return; destroyed = true; clearTimeout(startup); clearInterval(watchdog);
      cleanups.forEach(cleanup => cleanup()); hls?.destroy(); video.pause(); video.removeAttribute('src'); video.load();
    },
  };
  function error(message) { if (!destroyed) { controller.destroy(); update('error', message); } }
  update('connecting', 'Connecting…');
  video.muted = true; video.playsInline = true;
  on('playing', () => { lastFrameAt = Date.now(); });
  on('waiting', () => { if (!destroyed) update('buffering', 'Buffering…'); });
  on('timeupdate', () => {
    if (video.currentTime !== lastTime && video.readyState >= 2) { lastTime = video.currentTime; lastFrameAt = Date.now(); clearTimeout(startup); update('live', 'Live · a few seconds behind'); }
  });
  on('error', () => error('This stream cannot play. Check the source codec and connection.'));
  on('pause', () => { if (!destroyed) update('paused', 'Paused'); });
  startup = setTimeout(() => error('The stream did not start within 22 seconds. Check that the camera is powered on and reachable on Wi-Fi.'), 22_000);
  watchdog = setInterval(() => { if (!destroyed && !video.paused && Date.now() - lastFrameAt > 15_000) error('Camera connection lost. Try again.'); }, 3000);
  async function connect() { try {
    if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = url;
    else {
      const Hls = await hlsLibrary();
      if (destroyed) return controller;
      if (!Hls.isSupported()) { error('This browser does not support the configured stream. Try Safari or an updated browser.'); return controller; }
      hls = new Hls({
        enableWorker: false,
        lowLatencyMode: false,
        manifestLoadingTimeOut: 20_000,
        levelLoadingTimeOut: 20_000,
        fragLoadingTimeOut: 20_000,
        manifestLoadingMaxRetry: 1,
        fragLoadingMaxRetry: 2,
        xhrSetup: xhr => { xhr.withCredentials = true; },
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        let serverMsg = '';
        if (typeof data.response?.data === 'string') {
          try { serverMsg = JSON.parse(data.response.data)?.error?.message || ''; } catch { /* ignore */ }
        }
        error(serverMsg || 'Could not pull the camera feed. Verify the camera is online or update its RTSP address.');
      });
      hls.loadSource(url); hls.attachMedia(video);
    }
    try { await video.play(); } catch (cause) { if (!destroyed && cause.name === 'NotAllowedError') { update('paused', 'Press play to start'); clearTimeout(startup); } }
  } catch (cause) { error(cause.message || 'Could not start this camera.'); } }
  void connect();
  return controller;
}
