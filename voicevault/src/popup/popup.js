document.getElementById('btnScrapePage').addEventListener('click', async function () {
  const radioButtons = document.getElementsByName('pageType');
  let selectedValue = "";

  for (let i = 0; i < radioButtons.length; i++) {
    if (radioButtons[i].checked) {
      selectedValue = radioButtons[i].value;
      break;
    }
  }

  if (!selectedValue) {
    document.getElementById("result").innerHTML = "Result: Please select a page type!";
    return;
  }

  document.getElementById("result").innerHTML = "Processing... Watch the target page tab!";

  // 1. Get the current active tab context
  chrome.tabs.query({ active: true, currentWindow: true }, async function (tabs) {
    if (!tabs || !tabs[0]) return;
    const activeTab = tabs[0];

    try {
      let response;

      if (selectedValue === 'infiniteScroll') {
        // Execute the long scroll function directly on the target tab
        response = await chrome.scripting.executeScript({
          target: { tabId: activeTab.id },
          function: scrollAndScrapePage
        });
      } else {
        // Standard quick page extraction
        response = await chrome.scripting.executeScript({
          target: { tabId: activeTab.id },
          function: () => ({ scrolls: 0, htmlText: document.documentElement.outerHTML })
        });
      }

      if (response && response[0] && response[0].result) {
        const scrapedData = response[0].result;

        // 2. Leverage extension storage to pass large HTML text fields safely
        chrome.storage.session.set({
          scrapedPayload: {
            url: activeTab.url,
            pageType: selectedValue,
            scrolls: scrapedData.scrolls,
            htmlText: scrapedData.htmlText
          }
        }, function () {
          // 3. Open the results tab ONLY after data extraction finishes completely
          const targetPage = chrome.runtime.getURL('src/display.html');
          chrome.tabs.create({ url: targetPage });
        });
      }
    } catch (err) {
      document.getElementById("result").innerHTML = "Error: " + err.message;
    }
  });
});

// Keep your scrollAndScrapePage function definition at the bottom of popup.js exactly as it is:
async function scrollAndScrapePage() {
  let scrollCount = 0;
  let lastChangeTime = Date.now();
  const checkIntervalMs = 800;
  const maxIdleTimeMs = 10000;

  const scrollContainer = document.querySelector('ytd-app') || document.documentElement || document.body;
  const getScrollHeight = () => Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    scrollContainer.scrollHeight || 0
  );

  let lastHeight = getScrollHeight();

  const hud = document.createElement('div');
  hud.id = 'extension-scroll-hud';
  hud.style.cssText = `
        position: fixed !important;
        top: 10px !important;
        left: 50% !important;
        transform: translateX(-50%) !important;
        z-index: 2147483647 !important;
        background: rgba(0, 0, 0, 0.9) !important;
        color: #fff !important;
        padding: 12px 24px !important;
        font-family: Arial, sans-serif !important;
        font-size: 16px !important;
        font-weight: bold !important;
        border-radius: 30px !important;
        box-shadow: 0 4px 15px rgba(0,0,0,0.5) !important;
        pointer-events: none !important;
        text-align: center !important;
        border: 2px solid #ff9800 !important;
    `;
  hud.textContent = `Scraper Active — Scrolls: ${scrollCount}`;
  document.body.appendChild(hud);

  const updateHud = (text) => { hud.textContent = text; };

  window.scrollTo({ top: getScrollHeight(), behavior: 'smooth' });
  scrollContainer.scrollTo?.({ top: getScrollHeight(), behavior: 'smooth' });
  scrollCount++;
  updateHud(`Scraper Active — Scrolls: ${scrollCount}`);

  while (true) {
    await new Promise(resolve => setTimeout(resolve, checkIntervalMs));
    let currentHeight = getScrollHeight();

    if (currentHeight > lastHeight) {
      lastChangeTime = Date.now();
      lastHeight = currentHeight;
      window.scrollTo({ top: currentHeight, behavior: 'smooth' });
      scrollContainer.scrollTo?.({ top: currentHeight, behavior: 'smooth' });
      scrollCount++;
      updateHud(`Scraper Active — Scrolls: ${scrollCount}`);
    } else {
      let idleTime = Date.now() - lastChangeTime;
      let remainingSec = Math.ceil((maxIdleTimeMs - idleTime) / 1000);
      if (remainingSec > 0) {
        updateHud(`Waiting for elements... ${remainingSec}s — Total Scrolls: ${scrollCount}`);
      }
      if (idleTime >= maxIdleTimeMs) {
        break;
      }
    }
  }

  if (document.getElementById('extension-scroll-hud')) {
    hud.remove();
  }

  return {
    scrolls: scrollCount,
    htmlText: document.documentElement.outerHTML
  };
}
