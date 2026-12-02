// Makes Zakerly installable: registers the offline cache and shows an "install app" button.
(() => {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  }

  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone) return;

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  let deferred = null;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn";
  btn.textContent = "📲 ثبّت التطبيق";
  btn.hidden = true;
  btn.style.cssText = "position:fixed;z-index:30;left:max(16px,env(safe-area-inset-left,0px));bottom:calc(16px + env(safe-area-inset-bottom,0px));box-shadow:0 6px 20px rgba(0,0,0,.18)";
  if (matchMedia("(max-width:820px)").matches) btn.style.bottom = "calc(84px + env(safe-area-inset-bottom,0px))";

  const tip = document.createElement("div");
  tip.className = "sheet";
  tip.hidden = true;
  tip.setAttribute("dir", "rtl");
  tip.style.cssText = btn.style.cssText.replace("box-shadow:0 6px 20px rgba(0,0,0,.18)", "") + ";max-width:300px;font-size:14px";
  tip.textContent = "على الآيفون: دوس زرار المشاركة ⬆️ في Safari، وبعدين «إضافة إلى الشاشة الرئيسية».";

  document.body.append(btn, tip);

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e;
    btn.hidden = false;
  });
  if (isIOS) btn.hidden = false;

  btn.addEventListener("click", async () => {
    if (deferred) {
      deferred.prompt();
      await deferred.userChoice.catch(() => {});
      deferred = null;
      btn.hidden = true;
    } else if (isIOS) {
      tip.hidden = !tip.hidden;
    }
  });
  window.addEventListener("appinstalled", () => { btn.hidden = true; tip.hidden = true; });
})();
