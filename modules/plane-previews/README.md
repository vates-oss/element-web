# @element-hq/element-web-module-plane-previews

Authenticated previews of links to [Plane](https://plane.so) work items, projects and cycles in Element Web and Element
Desktop. Each viewer's client fetches them with that viewer's own Plane credentials; the sent event only carries the
URL.

Users connect from the invitation shown under messages with such links: they paste a Plane personal access
token, which the module checks with Plane and keeps on the device only. When Plane later refuses the token (expired
or revoked), the invitation comes back to reconnect.

Work in progress: OAuth is not supported yet.

## Configuration

Under the configuration key `io.element.element-web-modules.plane-previews`:

| Key                             | Type     | Description                                                 |
| ------------------------------- | -------- | ----------------------------------------------------------- |
| `instances`                     | string[] | Required. Origins of the Plane instances.                   |
| `auth.pat`                      | boolean  | Allow connecting with a personal API token. Default `true`. |
| `auth.oauth.client_id`          | string   | Client id of the OAuth app registered in Plane.             |
| `auth.oauth.redirect_uri`       | string   | Callback page Plane redirects to after consent.             |
| `auth.oauth.token_exchange_url` | string   | Endpoint holding the client secret, which talks to Plane.   |
| `auth.oauth.scope`              | string   | Space-separated OAuth scopes. Default `read`.               |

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
