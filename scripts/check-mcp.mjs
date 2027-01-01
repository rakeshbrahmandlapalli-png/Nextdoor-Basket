// Checks a running MCP endpoint with the official client, using both protocol versions.
// Read-only: it never places an order.   node scripts/check-mcp.mjs http://localhost:3000/api/mcp
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const endpoint = process.argv[2] ?? "http://localhost:3000/api/mcp";

async function check(label, options) {
  const client = new Client({ name: "check-mcp", version: "1.0.0" }, options);
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint)));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["find_shops", "prepare_basket", "search_products"]);
  for (const tool of tools) assert.ok(tool.title && tool.annotations.readOnlyHint === true && tool.annotations.destructiveHint === false, `${tool.name} annotations`);

  const { shops } = (await call("find_shops")).structuredContent;
  assert.ok(shops.length > 0, "at least one open shop");
  const { shop } = shops[0];

  const found = (await call("search_products", { shop, in_stock_only: true, limit: 2 })).structuredContent;
  assert.ok(found.products.length > 0, "at least one product in stock");
  const product = found.products[0];
  const word = product.name.split(" ")[0];
  const search = (await call("search_products", { shop, query: word })).structuredContent;
  assert.ok(search.products.some((item) => item.product_id === product.product_id), `"${word}" finds ${product.name}`);

  const basket = (await call("prepare_basket", { shop, items: [{ product_id: product.product_id, quantity: 2 }] })).structuredContent;
  assert.equal(basket.subtotal, Math.round(product.price * 200) / 100);
  assert.equal(basket.order_placed, false);
  const link = new URL(basket.basket_url);
  assert.equal(link.pathname, `/s/${shop}`);
  assert.equal(link.searchParams.get("items"), `${product.product_id}.2`);

  const unknown = await call("search_products", { shop: "no-such-shop" });
  assert.ok(unknown.isError && unknown.content[0].text.includes("find_shops"));
  console.log(`ok: ${label} (protocol ${client.getNegotiatedProtocolVersion()})`);
  await client.close();
  return basket.basket_url;
}

await check("older clients");
console.log(await check("current protocol", { versionNegotiation: { mode: "auto" } }));
