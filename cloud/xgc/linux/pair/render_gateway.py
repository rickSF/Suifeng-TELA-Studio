"""Render an isolated nginx include to stdout. Does not install or start services."""
from pathlib import Path
from pair_core import active_instance, host


def render(iid):
    template = Path(__file__).with_name("studio-nginx.conf.in").read_text(encoding="utf-8")
    name = host(iid, 80)
    return template.replace("@@HOST@@", name).replace("@@ORIGIN_RE@@", name.replace(".", "[.]"))


if __name__ == "__main__":
    print(render(active_instance()))
