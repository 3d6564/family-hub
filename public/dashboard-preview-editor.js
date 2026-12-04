/** Edit a screen through its real Home renderer, keeping draft controls in the admin workspace.
 * Bound viewport dimensions to 320–3840 by 320–2160 CSS pixels.
 * Reject failed or cancelled loads; callers must destroy completed editors when closing their workspace.
 */
export async function createRemoteDashboardEditor({ parent, id, layout, viewport, onChange, signal }) {
  const shell = document.createElement('section');
  shell.className = 'remote-dashboard-editor';
  const scroll = document.createElement('div');
  scroll.className = 'visual-grid-scroll';
  const holder = document.createElement('div');
  holder.style.overflow = 'hidden';
  const frame = document.createElement('iframe');
  frame.className = 'dashboard-editor-frame';
  frame.title = 'Editable Home preview';
  const url = new URL('/', location.href);
  url.searchParams.set('preview', '1');
  url.searchParams.set('screen', String(id));
  url.searchParams.set('layoutEditor', '1');
  url.hash = 'home';
  let width = 1280, height = 720, controls, zoom;
  function fit() {
    const style = getComputedStyle(scroll);
    const available = scroll.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const scale = zoom?.value === 'actual' ? 1 : Math.min(1, Math.max(1, available) / width);
    frame.style.transform = `scale(${scale})`;
    holder.style.width = `${width * scale}px`;
    holder.style.height = `${height * scale}px`;
  }
  function resize(next) {
    if (!Number.isFinite(next?.width) || !Number.isFinite(next?.height) || next.width <= 0 || next.height <= 0) return;
    width = Math.max(320, Math.min(3840, next.width));
    height = Math.max(320, Math.min(2160, next.height));
    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    const summary = shell.querySelector('.grid-extra-tools summary');
    if (summary) summary.textContent = `Screen workspace · ${width} × ${height}`;
    fit();
  }
  holder.append(frame); scroll.append(holder); shell.append(scroll); parent.append(shell);
  resize(viewport);
  const observer = new ResizeObserver(fit);
  observer.observe(scroll);
  const destroy = () => { observer.disconnect(); controls?.destroy(); shell.remove(); };
  try {
    controls = await new Promise((resolve, reject) => {
      const abort = () => finish(new Error('Preview loading cancelled.'));
      function finish(error, value) {
        signal?.removeEventListener('abort', abort);
        frame.removeEventListener('load', loaded);
        if (error) reject(error); else resolve(value);
      }
      async function loaded() {
        try {
          if (frame.contentWindow.location.href === 'about:blank') return;
          const bridge = await frame.contentWindow.familyHubPreviewEditor?.ready;
          if (!bridge) throw new Error('The editable preview could not start. Sign in as an adult and reopen the editor.');
          const value = await bridge.attachPreview(layout, onChange, {
            document,
            anchorRect(node) {
              const outer = frame.getBoundingClientRect(), inner = node.getBoundingClientRect();
              const scale = outer.width / frame.offsetWidth;
              return { left: outer.left + inner.left * scale, right: outer.left + inner.right * scale, top: outer.top + inner.top * scale, bottom: outer.top + inner.bottom * scale };
            },
          });
          if (signal?.aborted || !frame.isConnected) { value.destroy(); return; }
          finish(null, value);
        } catch (error) { finish(error); }
      }
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      frame.addEventListener('load', loaded);
      frame.src = url.href;
    });
    // Keep controls readable at fit zoom; their handlers still edit the child Home grid.
    shell.prepend(controls.tools);
    controls.tools.append(controls.widgets);
    zoom = controls.tools.querySelector('[aria-label="Preview zoom"]');
    zoom.onchange = fit;
    resize(viewport);
    return {
      value: () => controls.value().grid,
      update: grid => controls.update(grid),
      cards: cards => controls.cards(cards),
      presentation: preferences => controls.presentation(preferences),
      viewport: resize,
      disabled(disabled) {
        for (const input of shell.querySelectorAll('button,select')) input.disabled = disabled;
        controls.disabled(disabled);
      },
      destroy,
    };
  } catch (error) { destroy(); throw error; }
}
