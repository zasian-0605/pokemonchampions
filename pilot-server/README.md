# Pokémon Game Pilot server

OAuth-protected remote-browser MCP server for the user's Pokémon Champions game.

## Tools
- `open_game`: open the fixed game URL
- `inspect_page`: read visible page text
- `take_screenshot`: return a screenshot image
- `click_text`: click a visible exact-text element
- `click_coordinates`: click within the fixed viewport
- `fill_labeled_input`: fill a labeled input
- `close_browser`: close the browser session

## Authentication
- OAuth authorization-code flow with PKCE (S256).
- Client ID Metadata Documents are advertised for ChatGPT's custom MCP connection.
- The user must set `PILOT_LOGIN_PASSWORD` as a private Render environment variable.
- The password is entered only on this service's authorization page and is exchanged for a short-lived signed bearer token.
- MCP requests reject missing or invalid tokens.
- The old `PILOT_ACCESS_TOKEN` variable is no longer used.
- No arbitrary URL navigation tool is exposed.

## Deploy
Deploy as a separate Render Docker web service using `pilot-server/Dockerfile`.
Set `PILOT_LOGIN_PASSWORD` in the service's Environment page before connecting ChatGPT.
The free instance may sleep while idle, and the browser session is ephemeral.
