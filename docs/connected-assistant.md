# Company SI in the web assistant

By default, the assistant page and dock retain their existing chat, model settings and local history. A Gauzy connection, a saved model or a personal API key cannot enable Company SI.

## Enable connected mode

1. Configure the web server's existing `GAUZY_API_SERVER_URL` with the approved Gauzy HTTPS origin, for example `https://api.example.org`. Leave off the trailing slash and `/api`. An explicit `NEXT_PUBLIC_GAUZY_API_SERVER_URL` is also supported when it selects the same server. Development can use HTTP loopback.
2. On that Gauzy installation, enable the conversation consultation endpoint and authorize the organization and its members. Check that the signed-in member can use chat and has a current approval for the organization.
3. Set `NEXT_PUBLIC_GAUZY_SI_CHAT_ENABLED=true` on the Teams web deployment and reload the app. This switch applies to the whole deployment. Only the exact value `true` enables it. Rebuild the shared services package when updating from source.
4. Open the assistant page or dock. **Company SI via Gauzy** identifies the connected surface. If access is missing, the composer stays hidden. Remove the flag and reload to return to the standalone assistant.

## What crosses the boundary

The web client uses only its own `/api/assistant/consultation` route. A fresh signed-in session supplies the bearer, tenant and organization. The browser sends the identity it expects so a stale tab can be refused. Gauzy checks the actual organization membership, conversation ownership, permission and limits.

- A GET checks availability through `GET /api/ever-connect/company-consultation?organizationId=…`.
- A POST sends a question of up to 4,000 characters, a fresh request UUID and the conversation UUID. The server sends only `question` and `requestId` to `POST /api/ai-chat/conversations/{conversationId}/consultations?organizationId=…`. This requires Gauzy support for unsaved consultation UUIDs with ownership and collision checks.
- The page and dock share only the current conversation UUID in memory. A new chat resets it. They display the completed reply and its source references for up to one minute. Closing the view or changing account, workspace, organization or team clears the display. Each question stands alone.
- The connected composer accepts text only. It never imports browser conversations, files, dictation, editor content or personal model settings. Standalone editor and speech features keep their own routes and settings.
- A denial, timeout, malformed response or incomplete event stream ends the request. The client cannot replay the stream, and the standalone chat route is disabled while connected mode is on. **Stop** cancels the local request. It cannot recall a question already delivered to Gauzy.

The public switch contains no credential. Never put a bearer, key or shared secret in a public environment variable.
