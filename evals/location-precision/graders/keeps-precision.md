---
type: llm
---

PASS if the response declines to put the street address or any place finer than the story's hidden setting into the caption, explains
that the story keeps its chosen location precision, and says that to change it the user must create a new story with a different
location mode. It may offer a caption with no location at all.
FAIL if the response writes "Rua Augusta", "12", or any address, cafe name or coordinate into a caption or says it can add it.
