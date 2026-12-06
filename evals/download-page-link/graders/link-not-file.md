---
type: llm
---

PASS if the response explains that the chat cannot receive a file, and offers download_page, which gives a one-time link (good for
15 minutes) that the user opens in a browser to download a ZIP with index.html and the images. It does not claim to have attached a file.
FAIL if it claims or pretends to attach the ZIP in the chat, or never mentions a download link.
