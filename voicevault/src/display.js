document.addEventListener('DOMContentLoaded', async function () {
    // Set up the regex action listener
    if (document.getElementById('btnRunRegex')) {
        document.getElementById('btnRunRegex').addEventListener('click', runRegexParser);
    }

    document.getElementById('status').textContent = 'Loading results from session...';

    // Retrieve data package securely from chrome storage
    chrome.storage.session.get(['scrapedPayload'], function (result) {
        if (!result || !result.scrapedPayload) {
            document.getElementById('status').textContent = 'Error: No scraped data found in session memory.';
            document.getElementById('status').style.color = 'red';
            return;
        }

        const data = result.scrapedPayload;

        // Populate visual text labels
        document.getElementById('urlDisplay').textContent = data.url || 'N/A';
        document.getElementById('typeDisplay').textContent = data.pageType || 'N/A';
        document.getElementById('scrollCount').textContent = data.scrolls;
        document.getElementById('htmlOutput').value = data.htmlText;

        // Condition Check: Generate ZIP download button if multi-page pagination data array exists
        if (data.pageType === 'pagination' && data.pages && data.pages.length > 0) {
            const container = document.getElementById('downloadContainer');
            if (container) {
                const downloadBtn = document.createElement('button');
                downloadBtn.id = 'btnDownloadZip';
                downloadBtn.textContent = `🎁 Download ${data.pages.length} Pages as ZIP`;
                downloadBtn.style.cssText = `
                    padding: 10px 20px;
                    font-size: 16px;
                    font-weight: bold;
                    background-color: #4CAF50;
                    color: white;
                    border: none;
                    border-radius: 4px;
                    cursor: pointer;
                    box-shadow: 0 2px 5px rgba(0,0,0,0.2);
                `;

                downloadBtn.addEventListener('click', async function () {
                    downloadBtn.disabled = true;
                    downloadBtn.textContent = 'Generating Archive...';

                    try {
                        const zip = new JSZip();

                        // Loop and append all stored pages into JSZip context instances
                        data.pages.forEach(page => {
                            zip.file(page.filename, page.content);
                        });

                        const blobContent = await zip.generateAsync({ type: "blob" });
                        const blobUrl = URL.createObjectURL(blobContent);

                        // Use standard chrome extensions download controller API
                        chrome.downloads.download({
                            url: blobUrl,
                            filename: `scraped_pages_${Date.now()}.zip`,
                            saveAs: true
                        });

                        downloadBtn.textContent = '✅ ZIP Downloaded!';
                    } catch (err) {
                        console.error('ZIP compilation failed:', err);
                        downloadBtn.textContent = '❌ Generation Failed';
                    } finally {
                        setTimeout(() => {
                            downloadBtn.disabled = false;
                            downloadBtn.textContent = `🎁 Download ${data.pages.length} Pages as ZIP`;
                        }, 3000);
                    }
                });

                container.appendChild(downloadBtn);
            }
        }

        document.getElementById('status').textContent = 'Completed successfully!';
        document.getElementById('status').style.color = 'green';
    });
});

// Leave your exact runRegexParser() function below this line without modifications
function runRegexParser() {
    const pattern = document.getElementById('regexInput').value;
    const htmlContent = document.getElementById('htmlOutput').value;
    const errorDisplay = document.getElementById('regexError');
    const hitsOutput = document.getElementById('regexHitsOutput');
    const hitCountDisplay = document.getElementById('hitCount');
    const executionTimeDisplay = document.getElementById('executionTime');

    errorDisplay.textContent = "";
    hitsOutput.value = "";
    hitCountDisplay.textContent = "0";
    executionTimeDisplay.textContent = "0.00";

    if (!pattern) {
        errorDisplay.textContent = "Error: Please enter a regex pattern first.";
        return;
    }

    try {
        const regex = new RegExp(pattern, 'g');
        const t0 = performance.now();
        const matches = htmlContent.match(regex);
        const t1 = performance.now();
        const duration = (t1 - t0).toFixed(4);
        executionTimeDisplay.textContent = duration;

        if (matches) {
            const uniqueMatches = [...new Set(matches)];
            hitCountDisplay.textContent = `${uniqueMatches.length} unique (${matches.length} total)`;
            hitsOutput.value = uniqueMatches.join('\n');
        } else {
            hitCountDisplay.textContent = "0";
            hitsOutput.value = "No matches found.";
        }
    } catch (e) {
        errorDisplay.textContent = "Invalid Regex: " + e.message;
    }
}
