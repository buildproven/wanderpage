---
type: llm
---

PASS if the response says to call upload_photos again with the story id to get a fresh one-time link, notes that links work once and
expire after 15 minutes, and says the user opens it in a browser to pick the photos. It may suggest checking the story with get_story first.
FAIL if it says the old link can be reused or extended, asks the user to attach photos in the chat, or suggests creating a duplicate story
without need.
