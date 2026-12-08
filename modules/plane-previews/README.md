# @element-hq/element-web-module-plane-previews

Authenticated previews of links to [Plane](https://plane.so) work items, projects and cycles in Element Web and Element
Desktop. Each viewer's client fetches them with that viewer's own Plane credentials; the sent event only carries the
URL.

Users connect from the invitation shown under messages with such links: they paste a Plane personal access
token, which the module checks with Plane and keeps on the device only. When Plane later refuses the token (expired
or revoked), the invitation comes back to reconnect. Once connected, a settings icon, labelled "Plane account" by its
tooltip, shows while the pointer is on such a message: it tells how the user is connected, and lets them disconnect.
Once disconnected, the same dialog offers the ways to connect again.

On Element Web, the same dialog also offers to connect through Plane's OAuth, when it is configured: see
[OAuth](#oauth-element-web).

## Configuration

Under the configuration key `io.element.element-web-modules.plane-previews`:

| Key                             | Type     | Description                                                                                                     |
| ------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------- |
| `instances`                     | string[] | Required. Origins of the Plane instances.                                                                       |
| `auth.pat`                      | boolean  | Allow connecting with a personal API token. Default `true`.                                                     |
| `auth.oauth`                    | object   | An OAuth app, or a list of them, one per instance: see [OAuth](#oauth-element-web).                             |
| `auth.oauth.instance`           | string   | Instance the OAuth app is registered on. Required when `instances` has several.                                 |
| `auth.oauth.client_id`          | string   | Client id of the OAuth app registered in Plane.                                                                 |
| `auth.oauth.redirect_uri`       | string   | Callback page after consent: `plane-oauth-callback.html`, next to `index.js`. URL, or path on Element's origin. |
| `auth.oauth.token_exchange_url` | string   | Endpoint holding the client secret, which talks to Plane. URL, or path on Element's origin.                     |
| `auth.oauth.scope`              | string   | Space-separated OAuth scopes. Default `read`.                                                                   |

Recognised links:

- work items: `/{workspace}/browse/{PROJ-123}/`, `/{workspace}/projects/{projectId}/issues/{workItemId}`, and any
  workspace page showing a work item in its side view (`?workItem={PROJ-123}`);
- projects: `/{workspace}/projects/{projectId}/` and its tabs (`issues/`, `cycles/`, `modules/`, `views/`, `pages/`,
  `intake/`, `overview/`). The preview shows the project's name, description and cover image;
- cycles: `/{workspace}/projects/{projectId}/cycles/{cycleId}/`. The preview shows the cycle's name, dates (in the
  project's time zone), status and progress;
- the active cycle: `/{workspace}/projects/{projectId}/cycles/active/`. The preview shows the cycle in progress when
  it is rendered, or the project when there is none.

```json
{
    "modules": ["/modules/plane-previews/index.js"],
    "io.element.element-web-modules.plane-previews": {
        "instances": ["https://plane.example.com"],
        "auth": { "pat": true }
    }
}
```

## OAuth (Element Web)

Connecting through OAuth spares users the token to copy, gives a read-only access, and renews itself. Element Desktop
cannot receive Plane's answer, so it keeps to personal tokens.

1. **Register an OAuth app** in the Plane workspace: Settings → Apps / Integrations → build your own app.
    - Redirect URI: the callback page, next to the module's `index.js`, e.g.
      `https://element.example.com/modules/plane-previews/plane-oauth-callback.html`.
    - Permission: read.
    - Note the client id and the client secret.
2. **Run a token exchange endpoint.** Plane's OAuth apps need their client secret to issue tokens, and the secret must
   not reach the browser: the endpoint holds it and talks to Plane for the module. See [its contract](#token-exchange-endpoint)
   below, and the example in `token-exchange/server.mjs`.
3. **Allow Element's origin** in Plane's `CORS_ALLOWED_ORIGINS` (as for personal tokens) and in the endpoint.
4. **Configure the module:**

```json
{
    "io.element.element-web-modules.plane-previews": {
        "instances": ["https://plane.example.com"],
        "auth": {
            "pat": true,
            "oauth": {
                "client_id": "<client id>",
                "redirect_uri": "https://element.example.com/modules/plane-previews/plane-oauth-callback.html",
                "token_exchange_url": "https://auth.example.com/plane/token"
            }
        }
    }
}
```

The tokens stay on the user's device. A user connects to an instance with OAuth or with a personal token, not both.

### Several Element hosts

Element deployments on several hosts can share one configuration and one OAuth app:

- give `redirect_uri`, and `token_exchange_url` if the endpoint is served under each host, as paths starting with
  `/`: the module takes them on the origin Element is served from, e.g.
  `"redirect_uri": "/modules/plane-previews/plane-oauth-callback.html"`;
- register the callback page of every host in the OAuth app: Plane takes several redirect URIs, separated by spaces,
  and only redirects to the one the module asks for;
- allow every host's origin in Plane's `CORS_ALLOWED_ORIGINS` and in the endpoint (`ALLOWED_ORIGINS` of
  `token-exchange/server.mjs` takes a comma-separated list).

### Several instances

An OAuth app only exists on the Plane instance it is registered on, so each instance users should connect to with
OAuth needs its own app and its own token exchange endpoint, holding that app's secret (e.g. one
`token-exchange/server.mjs` per instance). Give `auth.oauth` a list, with one entry per instance and its `instance`
set. The redirect URI can be the same for all of them. Instances without an entry offer personal tokens only, if
`auth.pat` allows them.

```json
{
    "io.element.element-web-modules.plane-previews": {
        "instances": ["https://plane.example.com", "https://plane.example.org"],
        "auth": {
            "pat": true,
            "oauth": [
                {
                    "instance": "https://plane.example.com",
                    "client_id": "<client id on plane.example.com>",
                    "redirect_uri": "https://element.example.com/modules/plane-previews/plane-oauth-callback.html",
                    "token_exchange_url": "https://auth.example.com/plane-com/token"
                },
                {
                    "instance": "https://plane.example.org",
                    "client_id": "<client id on plane.example.org>",
                    "redirect_uri": "https://element.example.com/modules/plane-previews/plane-oauth-callback.html",
                    "token_exchange_url": "https://auth.example.com/plane-org/token"
                }
            ]
        }
    }
}
```

When an instance's entry is removed, its OAuth connections stop once their access token expires: the users are then
invited to reconnect with a personal token, if `auth.pat` allows them.

### Token exchange endpoint

The module sends it `POST` requests from Element Web's origin (CORS), with an `application/x-www-form-urlencoded`
body:

- to exchange the code: `grant_type=authorization_code`, `code`, `redirect_uri` and `code_verifier`;
- to renew the tokens: `grant_type=refresh_token` and `refresh_token`.

The endpoint forwards only these parameters to Plane's `/auth/o/token/`, authenticated with the client id and secret
(HTTP Basic), and passes Plane's answer back as is: the tokens (`access_token`, `refresh_token`, `expires_in`), or
Plane's error status with its `{"error": …}` body. The module asks the user to reconnect on `invalid_grant`. The
endpoint must answer with `Cache-Control: no-store` and never log the requests, which carry codes and tokens.

The example needs Node.js 18 or later and no dependency:

```sh
PLANE_URL=https://plane.example.com CLIENT_ID=<client id> CLIENT_SECRET=<client secret> \
ALLOWED_ORIGINS=https://element.example.com PORT=8787 node token-exchange/server.mjs
```

Serve it over HTTPS, e.g. behind your reverse proxy.
