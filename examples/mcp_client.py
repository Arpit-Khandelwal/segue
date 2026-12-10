"""Call the Segue MCP server the way an agent would, over stdio, and print what comes back.

    uv run python examples/mcp_client.py
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parent.parent
SERVER = StdioServerParameters(command="uv", args=["run", "python", str(ROOT / "pipeline" / "mcp_server.py")], cwd=str(ROOT))

CALLS = [
    ("thread", {"source": "Johann Sebastian Bach", "target": "Daft Punk", "cited_only": True}),
    ("thread", {"source": "Daft Punk", "target": "Johann Sebastian Bach", "lineage": True}),
    ("cypher", {"query": "CREATE (:Artist {name: 'Nobody'})"}),
]


async def main() -> None:
    async with stdio_client(SERVER) as (read, write), ClientSession(read, write) as session:
        await session.initialize()
        tools = await session.list_tools()
        print("tools:", ", ".join(t.name for t in tools.tools))
        for name, args in CALLS:
            result = await session.call_tool(name, args)
            body = json.loads(result.content[0].text)
            print(f"\n>>> {name}({json.dumps(args, ensure_ascii=False)})")
            for route in body.get("routes", []):
                print(f"{route['steps']} steps: {' > '.join(route['artists'])}")
                for hop in route["hops"]:
                    print(f"  - {hop['says']}  [{hop['source']}]  ({hop['from']['qid']} -> {hop['to']['qid']})")
            rest = {k: v for k, v in body.items() if k not in ("routes", "cypher", "params", "from", "to")}
            print(json.dumps(rest, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
