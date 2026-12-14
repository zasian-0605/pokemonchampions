# Pokémon Game Pilot server

Authenticated remote-browser MCP server for the Pokémon Champions game.

## Tools
- `open_game`: open the fixed game URL
- `inspect_page`: read visible page text
- `take_screenshot`: return a screenshot image
- `click_text`: click a visible exact-text element
- `click_coordinates`: click within the fixed viewport
- `fill_labeled_input`: fill a labeled input
- `close_browser`: close the browser session

## Security
- MCP requests require `Authorization: Bearer <PILOT_ACCESS_TOKEN>`.
- No arbitrary URL navigation tool is exposed.
- Do not put account passwords or private credentials into chat.
- This server is for inspecting and testing the user's own game.

## Deploy
Deploy as a separate Render Docker web service using `pilot-server/Dockerfile`.
Set `PILOT_ACCESS_TOKEN` as a secret environment variable.
The free instance may sleep while idle, and the browser session is ephemeral.
