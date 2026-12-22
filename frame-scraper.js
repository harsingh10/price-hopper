// Runs on web pages, but only acts when the page is inside Price Hopper's own hidden frame.
(function () {
  if (window === window.top) return;
  let mine = false;
  try { mine = [...(location.ancestorOrigins || [])].includes("chrome-extension://" + chrome.runtime.id); } catch (e) {}
  if (!mine) return;
  const token = (location.hash.match(/ph=(\w+)/) || [])[1] || window.name;
  if (!token) return;
  let tries = 0;
  const tick = () => {
    let cands = [];
    try { cands = scrapeSearchResults(document, location.href); } catch (e) {}
    if (cands.length || ++tries >= 12) {
      try { chrome.runtime.sendMessage({ type: "ph-result", token, cands }); } catch (e) {}
    } else setTimeout(tick, 1000);
  };
  setTimeout(tick, 1200);
})();
