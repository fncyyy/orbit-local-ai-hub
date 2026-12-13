# Orbit — Local AI Command Center

Run llama.cpp models on macOS and Ubuntu. Chat locally, see how much memory
a model needs, and compare answers and speed on your own hardware.

![Orbit — Local AI Command Center](public/og.png)

## Start chatting

1. Download the [latest release](https://github.com/fncyyy/orbit-local-ai-hub/releases/latest) and install the `.pkg` on macOS 14+ or the `.deb` on Ubuntu Desktop. Open **Orbit**.
2. Keep the recommended model or pick a smaller download.
3. Choose **Alongside other apps** to keep other apps responsive, or **Mainly for AI**
   to use all physical cores.
4. Select **Download and start chatting**.

Orbit downloads llama.cpp and the model, checks the files, chooses settings
for your computer, and tests a reply before opening Chat. The first download
needs internet access. The desktop app includes Node.js.

Already have a model? Choose **Use an existing installation** during setup
or import a GGUF file in **Models**. To update or roll back an engine installed
by Orbit, open **Settings → Local AI engine**.

See the [desktop guide](docs/desktop.md) for package builds, signing, updates,
and moving to another computer.

## Manage Orbit from another device

On the computer running your models, open **Settings → Remote access** and
select **Enable Tailscale**. Open the private link on another device signed in
to the same Tailscale account. [Remote access guide](docs/desktop.md#remote-access)

On a Mac, choose **Link Linux Server…** from Orbit’s menu bar and enter the
Linux dashboard’s HTTPS address. Switch between **This Mac** and **Linux**
from the dashboard or menu bar. [Switch computers](docs/desktop.md#switch-between-this-mac-and-linux)

For desktop packages, open **Settings → Orbit desktop → Check for updates** on
each host. Choose **Update when idle** to install a verified update.

## Run from source

With Node.js 22.13+ and npm installed, run these commands from the repository root.

```bash
npm ci
npm run dev
```

Open [127.0.0.1:5191](http://127.0.0.1:5191) and choose a model, or
choose **Explore Orbit first** to skip the download. Development uses a separate
profile in `data/dev/`. For a Git clone on `main`, open **Settings → Updates**
on the host computer to check for and install Orbit updates.

See [development options](docs/configuration.md#development-options) for custom
ports and SSH tunnels, or [Ubuntu services](docs/configuration.md#ubuntu-services)
to keep Orbit running after logout.

## Connect another app

Turn on **Advanced mode** in **Settings**, then open **Inference gateway**.
Create a key for each app and copy it when shown. In the app’s OpenAI-compatible
settings, enter the key and use the following values.

| Setting | Value |
| --- | --- |
| Base URL | Your Orbit address with `/v1` appended, e.g. `http://127.0.0.1:5191/v1` in development |
| Model | `current` for the loaded model, or a saved alias for a specific configuration |

Keep the raw llama.cpp port private. The [gateway](docs/gateway-design.md)
handles authentication, queuing, and model switching.

## Guides

- [Compare models, tune performance, and monitor resources](docs/operations-and-chat.md)
- [Configure services, private access, and backups](docs/configuration.md)
- [Set up the macOS widget](mac-widget/README.md)
- [Run checks](docs/operations-and-chat.md#verification) and [prepare a release](docs/publishing.md)

[MIT license](LICENSE)
