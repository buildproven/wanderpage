---
type: llm
---

PASS if the response, before or while creating the story, asks the user for the privacy choices (whether to keep photos with people in
them, and how precise locations on the page should be: broad, approximate or hidden) and a title, or states the defaults it will use
and invites a change. It explains that photos are added through a one-time upload link opened in a browser, because photos attached
to the chat do not reach the server.
FAIL if it asks the user to attach the photos to the chat, promises to read them from the chat, or never mentions the privacy choices.
