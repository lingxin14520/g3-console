// iOS-style UI motion controller inspired by emilkowalski/skills:
// 1. Sliding segmented tab bar (GPU-composited translateX)
// 2. Sonner-style floating toast stack
// 3. Live RC Motion 3 1920x1080 laser pointer visualizer
// 4. Connection status pill synchronization

export type ToastTone = "info" | "success" | "error";

export function showToast(message: string, tone: ToastTone = "info") {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  const item = document.createElement("div");
  item.className = "toast-item";
  item.dataset.tone = tone;
  const dot = document.createElement("span");
  dot.className = "toast-dot";
  const text = document.createElement("span");
  text.textContent = message;
  item.append(dot, text);
  stack.append(item);

  // Keep stack compact (max 3 visible)
  while (stack.children.length > 3) {
    stack.firstElementChild?.remove();
  }

  window.setTimeout(() => {
    item.dataset.leaving = "true";
    window.setTimeout(() => item.remove(), 420);
  }, 3200);
}

export function setConnectionPill(state: "idle" | "busy" | "connected", label: string) {
  const pill = document.getElementById("status-pill");
  const text = document.getElementById("status-pill-text");
  if (pill) pill.dataset.state = state;
  if (text) text.textContent = label;
}

export function updateMotionPad(nx: number, ny: number, down?: boolean) {
  const pad = document.getElementById("motion-pad");
  const dot = document.getElementById("motion-dot");
  const label = document.getElementById("motion-pad-label");
  if (!pad || !dot) return;
  const cx = Math.max(0, Math.min(1, nx));
  const cy = Math.max(0, Math.min(1, ny));
  const w = pad.clientWidth;
  const h = pad.clientHeight;
  dot.style.transform = `translate3d(${(cx * w).toFixed(1)}px, ${(cy * h).toFixed(1)}px, 0)`;
  if (typeof down === "boolean") dot.dataset.down = String(down);
  if (label) label.textContent = `AR 激光坐标 · ${Math.round(cx * 1919)}, ${Math.round(cy * 1079)}`;
}

export function mountIosNavigation() {
  const bar = document.getElementById("segmented-nav");
  const thumb = document.getElementById("segmented-thumb");
  if (!bar || !thumb) return;

  const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>(".seg-btn"));
  const panels = Array.from(document.querySelectorAll<HTMLElement>(".tab-panel"));
  let current = buttons[0]?.dataset.tab ?? "overview";

  function moveThumb(target: HTMLButtonElement) {
    thumb!.style.width = `${target.offsetWidth}px`;
    thumb!.style.transform = `translateX(${target.offsetLeft}px)`;
  }

  function selectTab(tab: string, animate = true) {
    current = tab;
    for (const btn of buttons) {
      const active = btn.dataset.tab === tab;
      btn.setAttribute("aria-selected", String(active));
      if (active) moveThumb(btn);
    }
    for (const panel of panels) {
      const show = tab === "all" || panel.dataset.panel === tab;
      if (show) {
        panel.hidden = false;
        if (animate) {
          panel.classList.add("entering");
          requestAnimationFrame(() => {
            requestAnimationFrame(() => panel.classList.remove("entering"));
          });
        }
      } else {
        panel.hidden = true;
      }
    }
  }

  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      if (tab && tab !== current) selectTab(tab, true);
    });
  }

  window.addEventListener("resize", () => {
    const active = buttons.find(b => b.dataset.tab === current);
    if (active) moveThumb(active);
  });

  // Position thumb on initial paint (keep all panels visible if smoke-check needs #telemetry)
  requestAnimationFrame(() => {
    const active = buttons.find(b => b.dataset.tab === current) ?? buttons[0];
    if (active) moveThumb(active);
  });
}
