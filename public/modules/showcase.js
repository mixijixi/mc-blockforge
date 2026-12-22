const skies = {
  day: ['#6baee4', '#f6fbff', 0],
  dusk: ['#615888', '#ffb67e', .45],
  night: ['#08122b', '#35476b', 1],
};

export function mountShowcase(engine, toast) {
  const canvas = engine.canvas;
  const dialog = document.createElement('dialog');
  dialog.id = 'showcase';
  dialog.innerHTML = `<div class="show-bar">
    <div class="show-group"><select class="select-input" aria-label="光照" id="show-light"><option value="day">晴天</option><option value="dusk">黄昏</option><option value="night">夜晚</option></select>
    <label>天空 <input type="color" id="sky-top"></label><label>地平线 <input type="color" id="sky-bottom"></label>
    </div><span class="divider"></span>
    <div class="show-group"><label class="tbtn"><input type="checkbox" id="show-orbit"> 环绕</label>
    <button class="tbtn" id="show-fit">居中</button>
    </div><span class="divider"></span>
    <div class="show-group"><label class="tbtn"><input type="checkbox" id="show-alpha"> 透明 PNG</label>
    <select class="select-input" id="show-size" aria-label="截图分辨率"><option value="2560">2K · 2560×1440</option><option value="3840">4K · 3840×2160</option></select>
    <button class="tbtn primary-brass" id="show-save">导出 PNG</button></div>
    <span class="divider"></span><div class="show-group"><button class="tbtn" id="show-hide">隐藏 · H</button><button class="tbtn" id="show-exit">退出 · Esc</button></div>
    <output role="status"></output></div>`;
  document.body.append(dialog);
  const get = id => dialog.querySelector('#' + id);
  const bar = dialog.firstElementChild;
  const status = bar.querySelector('output');
  const top = get('sky-top'), bottom = get('sky-bottom');
  const background = () => canvas.style.background = `linear-gradient(${top.value},${bottom.value})`;
  function preset() {
    const [a,b,light] = skies[get('show-light').value];
    top.value = a;
    bottom.value = b;
    engine.showLight = light;
    engine.needsRender = true;
    background();
  }
  get('show-light').onchange = preset;
  top.oninput = bottom.oninput = background;
  get('show-orbit').onchange = e => engine.setAutoRotate(e.target.checked);
  get('show-fit').onclick = () => engine.fitCameraToBounds({animate:true});
  get('show-exit').onclick = () => dialog.close();
  get('show-hide').onclick = () => bar.hidden = true;
  canvas.addEventListener('dblclick', () => { if (dialog.open) bar.hidden = !bar.hidden; });
  window.addEventListener('keydown', e => {
    if (!dialog.open) return;
    e.stopImmediatePropagation();
    if (e.code === 'KeyH' && !e.repeat) bar.hidden = !bar.hidden;
    if (e.key === 'Escape') { e.preventDefault(); dialog.close(); }
  }, true);
  const anchor = document.createComment('editor canvas');
  let orbit, oldBackground;
  document.querySelector('#btn-showcase').onclick = () => {
    orbit = engine.autoRotate;
    oldBackground = canvas.style.background;
    get('show-orbit').checked = orbit;
    get('show-light').value = engine.nightMode ? 'night' : 'day';
    bar.hidden = false;
    status.textContent = '拖动旋转 · 滚轮缩放 · 双击显隐工具栏';
    canvas.before(anchor);
    dialog.prepend(canvas);
    dialog.showModal();
    preset();
    engine.resize();
  };
  dialog.onclose = () => {
    anchor.replaceWith(canvas);
    canvas.style.background = oldBackground;
    engine.showLight = null;
    engine.setAutoRotate(orbit);
    engine.resize();
  };
  get('show-save').onclick = async () => {
    const save = get('show-save');
    save.disabled = true;
    status.textContent = '正在生成…';
    try {
      const width = Number(get('show-size').value);
      const out = document.createElement('canvas');
      out.width = width;
      out.height = width * 9 / 16;
      const ctx = out.getContext('2d');
      if (!get('show-alpha').checked) {
        const gradient = ctx.createLinearGradient(0,0,0,out.height);
        gradient.addColorStop(0, top.value);
        gradient.addColorStop(1, bottom.value);
        ctx.fillStyle = gradient;
        ctx.fillRect(0,0,width,out.height);
      }
      engine.captureFrame(ctx);
      const blob = await new Promise(resolve => out.toBlob(resolve,'image/png'));
      if (!blob) throw new Error('PNG 编码失败');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = '方块工坊-' + width + '-' + Date.now() + '.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),30000);
      status.textContent = '已生成 ' + width + ' × ' + out.height;
    } catch (err) {
      status.textContent = err.message;
      toast(err.message);
    } finally { save.disabled = false; }
  };
}
