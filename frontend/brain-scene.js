/* Apply precomputed Web-Avatar geometry without decoding claims in HA. */
(() => {
  "use strict";
  const decode = (value, limit) => {
    if (typeof value !== "string" || value.length > limit) throw new RangeError("Avatar buffer");
    const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0));
    if (bytes.length % 4) throw new RangeError("Avatar buffer length");
    const result = new Float32Array(bytes.buffer);
    if (!result.every(Number.isFinite)) throw new TypeError("Avatar buffer values");
    return result;
  };

  function show(renderer, scene) {
    if (scene.version !== "eve-avatar-scene-v1" || scene.renderer !== window.EveNeuroCloud.VERSION)
      throw new TypeError("Avatar scene version");
    const gl = renderer.gl;
    const points = decode(scene.buffers.nodes, 1400000);
    const fog = decode(scene.buffers.fog, 320000);
    const lines = decode(scene.buffers.lines, 10000000);
    const marked = decode(scene.buffers.marked, 320000);
    if (points.length % 17 || fog.length % 17 || lines.length % 18 || marked.length % 18
      || points.length / 17 !== scene.counts.nodes || fog.length / 17 !== scene.counts.fog
      || !Number.isInteger(scene.counts.edges) || scene.counts.edges < 0 || scene.counts.edges > 10000)
      throw new RangeError("Avatar buffer geometry");
    renderer.nodes = Array.from({length:points.length/17}, () => ({}));
    renderer.fog = Array.from({length:fog.length/17}, () => ({}));
    renderer.edges = Array.from({length:scene.counts.edges}, () => ({}));
    renderer.lineVertexCount = lines.length / 9;
    renderer.markedLineSegments = marked.length / 18;
    renderer.anatomyTopology = {};
    renderer.nodeArray = points;
    renderer.lineArray = lines;
    renderer.bufferCurveSegments = renderer.quality().curveSegments;
    renderer.positions = new Map();
    renderer.curves = new Map();
    renderer.pick = () => null;
    // The existing resize observer can redraw, but must not recompute the
    // authoritative geometry from placeholder nodes.
    renderer.setData = () => {
      renderer.bufferCurveSegments = renderer.quality().curveSegments;
      renderer.requestRender();
    };
    for (const [buffer, data] of [[renderer.nodeBuffer,points],[renderer.fogBuffer,fog],
      [renderer.lineBuffer,lines],[renderer.markedLineBuffer,marked]]) {
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      gl.bufferData(gl.ARRAY_BUFFER,data,gl.DYNAMIC_DRAW);
    }
    const started = performance.now() / 1000;
    for (const event of (scene.signals || []).slice(-88)) {
      if (!Number.isFinite(event.at) || Date.now() - event.at > 7000 || event.at > Date.now() + 2000 ||
          !Array.isArray(event.color) || event.color.length !== 3 ||
          !event.color.every(x=>Number.isFinite(x) && x >= 0 && x <= 1)) continue;
      const at = started - Math.max(0, Date.now() - event.at) / 1000;
      for (const offset of event.nodes || []) {
        if (!Number.isInteger(offset) || offset < 0 || offset % 17 || offset + 17 > points.length) continue;
        points.set(event.color,offset + 12);
        points[offset+16] = at;
        gl.bindBuffer(gl.ARRAY_BUFFER,renderer.nodeBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER,(offset+12)*4,points.subarray(offset+12,offset+17));
        renderer.claimImpulses.set(String(offset),{startedAt:at});
      }
      for (const [first,count] of event.edges || []) {
        if (!Number.isInteger(first) || !Number.isInteger(count) || first < 0 || count < 0 ||
            (first+count)*9 > lines.length) continue;
        for (let i=first*9; i<(first+count)*9; i+=9) {
          lines.set(event.color,i+3);
          lines[i+8] = at;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER,renderer.lineBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER,first*36,lines.subarray(first*9,(first+count)*9));
        renderer.relationImpulses.set(String(first),{startedAt:at});
      }
    }
    renderer.requestRender();
    renderer.startActivityMotion();
    renderer.syncAmbientMotion();
  }
  window.EveAvatarScene = Object.freeze({show});
})();
