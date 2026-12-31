// The width of the sidebar: it grows with the window, and its edge can be dragged (or moved with the arrow keys). A double
// click brings the automatic width back. Kept on each device. The idea follows upstream (MIT, see vendor/).
const KEPT = 'nimbus.side.width', LEAST = 230, MOST = 620;
export const sideWidth = (wanted, windowWidth) => Math.round(Math.min(Math.max(wanted, LEAST), MOST, Math.max(LEAST, windowWidth * .5)));

export function installSideWidth() {
  const root = document.documentElement, side = document.getElementById('side'), edge = document.getElementById('side-edge'); if (!side || !edge) return;
  const kept = () => { try { return Number(localStorage.getItem(KEPT)) || 0; } catch { return 0; } };
  const show = () => { edge.setAttribute('aria-valuenow', Math.round(side.getBoundingClientRect().width)); };
  function set(width, keep = true) { const w = width ? sideWidth(width, innerWidth) : 0; if (w) root.style.setProperty('--side-w', w + 'px'); else root.style.removeProperty('--side-w'); if (keep) try { w ? localStorage.setItem(KEPT, w) : localStorage.removeItem(KEPT); } catch {} show(); }
  let from = null;
  edge.addEventListener('pointerdown', e => { if (e.button) return; e.preventDefault(); from = {x: e.clientX, width: side.getBoundingClientRect().width, moved: false}; edge.setPointerCapture(e.pointerId); document.body.classList.add('side-sizing'); });
  edge.addEventListener('pointermove', e => { if (!from) return; const by = e.clientX - from.x; if (!from.moved && Math.abs(by) < 3) return; from.moved = true; set(from.width + by, false); });
  const end = () => { if (!from) return; const moved = from.moved; from = null; document.body.classList.remove('side-sizing'); if (moved) set(side.getBoundingClientRect().width); };
  edge.addEventListener('pointerup', end); edge.addEventListener('pointercancel', end); edge.addEventListener('lostpointercapture', end);
  edge.addEventListener('dblclick', () => set(0));
  edge.addEventListener('keydown', e => { const by = {ArrowLeft: -16, ArrowRight: 16}[e.key]; if (by) { e.preventDefault(); set(side.getBoundingClientRect().width + by); } else if (e.key === 'Home') { e.preventDefault(); set(0); } });
  window.addEventListener('resize', show); if (kept()) set(kept(), false); else show();
}
