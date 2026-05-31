document.getElementById('btnScrapePage').addEventListener('click', async function () {
  console.log("[SCRAPER] Click event triggered.");
  const radioButtons = document.getElementsByName('pageType');
  let selectedValue = "";

  for (let i = 0; i < radioButtons.length; i++) {
    if (radioButtons[i].checked) {
      selectedValue = radioButtons[i].value;
      break;
    }
  }

  console.log("[SCRAPER] Selected Scraping Mode:", selectedValue || "NONE SELECTED");

  if (!selectedValue) {
    document.getElementById("result").innerHTML = "Result: Please select a page type!";
    return;
  }

  document.getElementById("result").innerHTML = "Querying active browser tab context...";

  chrome.tabs.query({ active: true, currentWindow: true }, async function (tabs) {
    if (!tabs || !tabs[0]) {
      console.error("[SCRAPER ERROR] No active tab context identified.");
      document.getElementById("result").innerHTML = "Error: Active window tab not found.";
      return;
    }

    const activeTab = tabs[0];
    const currentUrl = activeTab.url;
    console.log("[SCRAPER] Target Tab Verified ID:", activeTab.id, "Target URL:", currentUrl);

    if (selectedValue === 'pagination') {
      const maxPages = parseInt(document.getElementById('maxPages').value, 10) || 1;
      console.log("[SCRAPER] Pagination mode selected. Max pages:", maxPages);
      document.getElementById("result").innerHTML = `Scraping pagination loops (Max ${maxPages})...`;

      try {
        console.log("[SCRAPER] Starting pagination fetch loop...");
        const pagesArray = await scrapePaginationToArray(currentUrl, maxPages);
        console.log("[SCRAPER] Pagination fetch complete. Pages collected:", pagesArray.length);

        if (pagesArray.length === 0) {
          throw new Error("Zero page bodies were collected. Network fetches failed or were blocked.");
        }

        const payload = {
          url: currentUrl,
          pageType: selectedValue,
          scrolls: 0,
          htmlText: `--- Paginated Data Mini-Log ---\nTotal Pages Fetched: ${pagesArray.length}`,
          pages: pagesArray
        };

        // Log payload size
        const payloadSizeMB = (JSON.stringify(payload).length / 1024 / 1024).toFixed(2);
        console.log(`[SCRAPER STORAGE] Payload size: ~${payloadSizeMB} MB`);

        if (JSON.stringify(payload).length > 10 * 1024 * 1024) {
          console.warn("[SCRAPER STORAGE WARNING] Data exceeds 10MB session storage limit.");
        }

        document.getElementById("result").innerHTML = "Writing payload into session storage...";
        chrome.storage.session.set({ scrapedPayload: payload }, function () {
          if (chrome.runtime.lastError) {
            console.error("[SCRAPER STORAGE CRITICAL ERROR]:", chrome.runtime.lastError.message);
            document.getElementById("result").innerHTML = `<b>Storage Error:</b> ${chrome.runtime.lastError.message}<br><small>Tip: Lower the max pages count. Session storage is capped at 10MB.</small>`;
            return;
          }
          console.log("[SCRAPER STORAGE] Data successfully stored.");
          document.getElementById("result").innerHTML = "Success! Routing to dashboard window...";
          const targetPage = chrome.runtime.getURL('src/display.html');
          chrome.tabs.create({ url: targetPage });
        });
      } catch (err) {
        console.error("[SCRAPER EXCEPTION]:", err);
        document.getElementById("result").innerHTML = "Runtime Execution Error: " + err.message;
      }
      return;
    } // End pagination handling

    // Handle infinite scroll or single page
    if (selectedValue === 'infiniteScroll') {
      console.log("[SCRAPER] Infinite scroll page detected. Injecting scroll automation...");
      try {
        const response = await chrome.scripting.executeScript({
          target: { tabId: activeTab.id },
          function: scrollAndScrapePage
        });
        if (response && response[0] && response[0].result) {
          const scrapedData = response[0].result;
          console.log("[SCRAPER] Infinite scroll data received. Text length:", scrapedData.htmlText.length);
          const payload = {
            url: currentUrl,
            pageType: selectedValue,
            scrolls: scrapedData.scrolls,
            htmlText: scrapedData.htmlText,
            pages: []
          };
          chrome.storage.session.set({ scrapedPayload: payload }, function () {
            if (chrome.runtime.lastError) {
              console.error("[SCRAPER STORAGE ERROR]:", chrome.runtime.lastError.message);
              document.getElementById("result").innerHTML = "Storage Error: " + chrome.runtime.lastError.message;
              return;
            }
            console.log("[SCRAPER STORAGE] Infinite scroll payload stored.");
            const targetPage = chrome.runtime.getURL('src/display.html');
            chrome.tabs.create({ url: targetPage });
          });
        } else {
          console.error("[SCRAPER INJECTION ERROR] No response or invalid data structure.", response);
          document.getElementById("result").innerHTML = "Injection failure: No data received.";
        }
      } catch (err) {
        console.error("[SCRAPER INJECTION EXCEPTION]:", err);
        document.getElementById("result").innerHTML = "Injection Exception Error: " + err.message;
      }
      return;
    } else if (selectedValue === 'single') {
      console.log("[SCRAPER] Single page detected. Injecting page content...");
      try {
        const response = await chrome.scripting.executeScript({
          target: { tabId: activeTab.id },
          function: () => ({ scrolls: 0, htmlText: document.documentElement.outerHTML })
        });
        if (response && response[0] && response[0].result) {
          const scrapedData = response[0].result;
          console.log("[SCRAPER] Single page data received. Text length:", scrapedData.htmlText.length);
          const payload = {
            url: currentUrl,
            pageType: selectedValue,
            scrolls: scrapedData.scrolls,
            htmlText: scrapedData.htmlText,
            pages: []
          };
          chrome.storage.session.set({ scrapedPayload: payload }, function () {
            if (chrome.runtime.lastError) {
              console.error("[SCRAPER STORAGE ERROR]:", chrome.runtime.lastError.message);
              document.getElementById("result").innerHTML = "Storage Error: " + chrome.runtime.lastError.message;
              return;
            }
            console.log("[SCRAPER STORAGE] Single page payload stored.");
            const targetPage = chrome.runtime.getURL('src/display.html');
            chrome.tabs.create({ url: targetPage });
          });
        } else {
          console.error("[SCRAPER INJECTION ERROR] No response or invalid structure.", response);
          document.getElementById("result").innerHTML = "Injection failure: No data received.";
        }
      } catch (err) {
        console.error("[SCRAPER INJECTION EXCEPTION]:", err);
        document.getElementById("result").innerHTML = "Injection Exception Error: " + err.message;
      }
      return;
    } else {
      // No default fallback; log error if pageType is unrecognized
      console.error("[SCRAPER] Unrecognized pageType:", selectedValue);
      document.getElementById("result").innerHTML = "Error: Unrecognized page type.";
    }
  });
});

// Your existing functions remain unchanged, including 'scrapePaginationToArray' and 'scrollAndScrapePage'
// Make sure to add debugging logs inside 'scrapePaginationToArray' for URL construction and fetch responses
async function scrapePaginationToArray(baseUrl, maxPages) {
  console.log("[PAGINATION CONSTRUCTOR] Initializing...");
  const pagesCollector = [];
  const pagePattern = /(?:page[=\/]|p[=\/]|p=)(\d+)/i;
  const match = baseUrl.match(pagePattern);
  let startPage = 1;
  let urlTemplate = baseUrl;

  if (match) {
    startPage = parseInt(match[1], 10);
    urlTemplate = baseUrl.replace(pagePattern, (fullMatch, number) => {
      return fullMatch.replace(number, '{PAGE_NUM}');
    });
    console.log(`[PAGINATION] Pattern detected. Template: ${urlTemplate}`);
  } else {
    urlTemplate = baseUrl.includes('?') ? `${baseUrl}&page={PAGE_NUM}` : `${baseUrl}?page={PAGE_NUM}`;
    console.log(`[PAGINATION] No pattern match. Template: ${urlTemplate}`);
  }

  for (let i = 0; i < maxPages; i++) {
    let targetUrl;
    let fileIndex;
    if (i === 0) {
      targetUrl = baseUrl;
      fileIndex = startPage;
    } else {
      fileIndex = startPage + i;
      targetUrl = urlTemplate.replace('{PAGE_NUM}', fileIndex);
    }
    console.log(`[FETCH LOOP] Requesting (${i + 1}/${maxPages}): ${targetUrl}`);
    try {
      const response = await fetch(targetUrl);
      console.log(`[FETCH RESPONSE] Status: ${response.status} (${response.statusText})`);
      if (!response.ok) {
        throw new Error(`HTTP error: ${response.status}`);
      }
      const htmlText = await response.text();
      console.log(`[FETCH SUCCESS] ${htmlText.length} characters fetched.`);
      pagesCollector.push({ filename: `page_${fileIndex}.html`, content: htmlText });
    } catch (err) {
      console.error(`[FETCH ERROR] at index ${fileIndex}:`, err);
      break;
    }
  }
  console.log("[PAGINATION] Fetching completed. Total pages:", pagesCollector.length);
  return pagesCollector;
}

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
