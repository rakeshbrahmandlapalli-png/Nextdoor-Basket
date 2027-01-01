import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MAX_BASKET_LINES, MAX_QTY, encodeBasket } from "@/lib/basket-link";
import { PLATFORM_NAME } from "@/lib/store-brand";
import { createPublicClient } from "@/lib/supabase";

/** Stored on orders that start from an assistant's link, so the founder dashboard can count them. */
const ORDER_SOURCE = "ai-assistant";
const MAX_RESULTS = 50;

type ShopRow = {
  id: string;
  slug: string;
  name: string;
  address: string | null;
  hours: Record<string, string> | null;
  min_order: number;
  delivery_fee: number;
  delivery_radius_km: number;
  delivery_enabled: boolean;
  pickup_enabled: boolean;
};
type ProductRow = { id: string; name: string; unit: string; price: number; in_stock: boolean; category_id: string | null };

const SHOP_COLUMNS = "id,slug,name,address,hours,min_order,delivery_fee,delivery_radius_km,delivery_enabled,pickup_enabled";
const PRODUCT_COLUMNS = "id,name,unit,price,in_stock,category_id";

/** A problem the assistant can explain or fix. Any other error is logged and reported without detail. */
class ToolProblem extends Error {}

function siteUrl() {
  if (process.env.SITE_URL) return process.env.SITE_URL;
  // A preview deployment links to itself, so a change can be tried before it is live.
  const host = process.env.VERCEL_ENV === "production" ? process.env.VERCEL_PROJECT_PRODUCTION_URL : process.env.VERCEL_URL;
  return host ? `https://${host}` : "http://localhost:3000";
}

function shopLink(slug: string, params: Record<string, string> = {}) {
  const url = new URL(`/s/${encodeURIComponent(slug)}`, siteUrl());
  url.search = new URLSearchParams({ src: ORDER_SOURCE, ...params }).toString();
  return url.toString();
}

const isDemo = (shop: ShopRow) => /^placeholder\b/i.test(shop.name);
const shopName = (shop: ShopRow) => (isDemo(shop) ? "Demo store (sample data)" : shop.name);
const DEMO_NOTE = "This is a demo store with sample products and prices. Orders placed there are not delivered.";
const demoNote = (shop: ShopRow) => (isDemo(shop) ? { note: DEMO_NOTE } : {});

const rupees = (value: number) => Math.round(value * 100) / 100;
/** `%`, `_` and `\` are wildcards in a Postgres pattern, and PostgREST reads `*` as `%`. */
const contains = (word: string) => `%${word.replace(/\*/g, "").replace(/[\\%_]/g, "\\$&")}%`;

/** Every word must appear in the name. A plural "s" is dropped so "biscuits" also finds "biscuit". */
function searchWords(query: string) {
  return query
    .split(/[\s,*]+/)
    .filter(Boolean)
    .slice(0, 8)
    .map((word) => (word.length > 3 && /[^s]s$/i.test(word) ? word.slice(0, -1) : word));
}

async function loadShop(slug: string) {
  const { data, error } = await createPublicClient().from("shops").select(SHOP_COLUMNS).eq("slug", slug).eq("active", true).maybeSingle<ShopRow>();
  if (error) throw error;
  if (!data) throw new ToolProblem(`No open shop has the ID "${slug}". Use find_shops to get a valid shop ID.`);
  return data;
}

async function loadCategories(shopId: string) {
  const { data, error } = await createPublicClient().from("categories").select("id,name").eq("shop_id", shopId).order("sort").returns<{ id: string; name: string }[]>();
  if (error) throw error;
  return data;
}

async function findShops({ query }: { query?: string }) {
  const { data, error } = await createPublicClient().from("shops").select(SHOP_COLUMNS).eq("active", true).order("name").returns<ShopRow[]>();
  if (error) throw error;
  const words = (query ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  const matches = data.filter((shop) => {
    const text = `${shopName(shop)} ${shop.address ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return {
    total_matches: matches.length,
    shops: matches.slice(0, MAX_RESULTS).map((shop) => ({
      shop: shop.slug,
      name: shopName(shop),
      address: shop.address,
      opening_hours: shop.hours,
      currency: "INR",
      minimum_order: shop.min_order,
      delivery: shop.delivery_enabled ? { fee: shop.delivery_fee, radius_km: shop.delivery_radius_km } : null,
      pickup: shop.pickup_enabled,
      url: shopLink(shop.slug),
      ...demoNote(shop),
    })),
  };
}

async function searchProducts({ shop: slug, query, category, in_stock_only, limit }: { shop: string; query?: string; category?: string; in_stock_only: boolean; limit: number }) {
  const shop = await loadShop(slug);
  const categories = await loadCategories(shop.id);
  const categoryNames = new Map(categories.map((item) => [item.id, item.name]));

  let request = createPublicClient().from("products").select(PRODUCT_COLUMNS, { count: "exact" }).eq("shop_id", shop.id).eq("active", true);
  if (category) {
    const match = categories.find((item) => item.name.toLowerCase() === category.trim().toLowerCase());
    if (!match) throw new ToolProblem(`${shopName(shop)} has no category "${category}". Its categories are: ${categories.map((item) => item.name).join(", ") || "none"}.`);
    request = request.eq("category_id", match.id);
  }
  for (const word of searchWords(query ?? "")) request = request.ilike("name", contains(word));
  if (in_stock_only) request = request.eq("in_stock", true);

  const { data, error, count } = await request.order("in_stock", { ascending: false }).order("sort").order("id").limit(limit).returns<ProductRow[]>();
  if (error) throw error;
  return {
    shop: shop.slug,
    shop_name: shopName(shop),
    currency: "INR",
    total_matches: count ?? data.length,
    products: data.map((product) => ({
      product_id: product.id,
      name: product.name,
      unit: product.unit,
      price: product.price,
      in_stock: product.in_stock,
      category: product.category_id ? (categoryNames.get(product.category_id) ?? null) : null,
    })),
    categories: categories.map((item) => item.name),
    ...demoNote(shop),
  };
}

async function prepareBasket({ shop: slug, items }: { shop: string; items: { product_id: string; quantity: number }[] }) {
  const shop = await loadShop(slug);
  const wanted = new Map<string, number>();
  for (const item of items) {
    const id = item.product_id.toLowerCase();
    wanted.set(id, (wanted.get(id) ?? 0) + item.quantity);
  }
  for (const quantity of wanted.values()) if (quantity > MAX_QTY) throw new ToolProblem(`The most of one product in a basket is ${MAX_QTY}.`);

  const { data, error } = await createPublicClient().from("products").select(PRODUCT_COLUMNS).eq("shop_id", shop.id).eq("active", true).in("id", [...wanted.keys()]).returns<ProductRow[]>();
  if (error) throw error;
  const found = new Map(data.map((product) => [product.id, product]));

  const lines = [];
  const unavailable = [];
  for (const [id, quantity] of wanted) {
    const product = found.get(id);
    if (!product) unavailable.push({ product_id: id, reason: "This shop does not sell a product with this ID." });
    else if (!product.in_stock) unavailable.push({ product_id: id, name: product.name, reason: "Out of stock." });
    else lines.push({ product_id: id, name: product.name, unit: product.unit, price: product.price, quantity, line_total: rupees(product.price * quantity) });
  }
  if (lines.length === 0) throw new ToolProblem(`None of these products can be bought from ${shopName(shop)} now: ${unavailable.map((item) => `${item.name ?? item.product_id} (${item.reason})`).join(" ")} Use search_products to find others.`);

  const subtotal = rupees(lines.reduce((sum, line) => sum + line.price * line.quantity, 0));
  return {
    shop: shop.slug,
    shop_name: shopName(shop),
    currency: "INR",
    items: lines,
    unavailable,
    subtotal,
    minimum_order: shop.min_order,
    amount_below_minimum: rupees(Math.max(0, shop.min_order - subtotal)),
    delivery_total: shop.delivery_enabled ? rupees(subtotal + shop.delivery_fee) : null,
    pickup_total: shop.pickup_enabled ? subtotal : null,
    basket_url: shopLink(shop.slug, { v: "basket", items: encodeBasket(lines.map((line) => ({ productId: line.product_id, qty: line.quantity }))) }),
    order_placed: false,
    next_step: "No order has been placed. The customer opens basket_url to review the basket and check out on the shop's page. The shop's prices at checkout apply.",
    ...demoNote(shop),
  };
}

/** Answers with the result, or with an error message that says what to do next. */
function answer<Args>(run: (args: Args) => Promise<Record<string, unknown>>) {
  return async (args: Args) => {
    try {
      const result = await run(args);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      if (!(error instanceof ToolProblem)) console.error("MCP tool failed", error);
      const text = error instanceof ToolProblem ? error.message : "The shop catalogue could not be reached. Try again in a minute.";
      return { content: [{ type: "text" as const, text }], isError: true };
    }
  };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const shopId = z.string().trim().min(1).max(100).describe("Shop ID: the `shop` value from find_shops.");

export function createBasketMcpServer() {
  const server = new McpServer(
    { name: "nextdoor-basket", title: PLATFORM_NAME, version: "0.1.0" },
    { instructions: `${PLATFORM_NAME} lists independent neighbourhood shops in India. Prices are in Indian rupees. Find a shop, search its products, then prepare a basket link. Customers place the order themselves on the shop's page, and pay by cash or UPI on delivery or pickup.` },
  );

  server.registerTool(
    "find_shops",
    {
      title: "Find shops",
      description: "Lists the neighbourhood shops in India that are on Nextdoor Basket, with address, opening hours, minimum order, and delivery and pickup details. Use it to get the shop ID that the other tools need.",
      inputSchema: z.object({ query: z.string().trim().max(100).optional().describe("Words from the shop's name or address, such as an area. Leave out to list all shops.") }),
      annotations: READ_ONLY,
    },
    answer(findShops),
  );

  server.registerTool(
    "search_products",
    {
      title: "Search a shop's products",
      description: "Searches one shop's products by name or category and returns price, pack size and whether each is in stock. Every word in the query must be in the product's name, so short queries such as \"rice\" find more.",
      inputSchema: z.object({
        shop: shopId,
        query: z.string().trim().max(100).optional().describe("Words from the product's name, in English. Leave out to browse."),
        category: z.string().trim().min(1).max(100).optional().describe("One of the shop's category names, as returned in `categories`."),
        in_stock_only: z.boolean().default(false).describe("True to leave out products that are out of stock."),
        limit: z.number().int().min(1).max(MAX_RESULTS).default(20).describe("The most products to return."),
      }),
      annotations: READ_ONLY,
    },
    answer(searchProducts),
  );

  server.registerTool(
    "prepare_basket",
    {
      title: "Prepare a basket link",
      description: "Prices a list of products from one shop and returns a link that opens the shop's page with them in the basket. It does not place an order, reserve stock or take payment: the customer does the checkout on the shop's page. Call it again with the full list to change the basket.",
      inputSchema: z.object({
        shop: shopId,
        items: z
          .array(z.object({ product_id: z.guid().describe("The `product_id` from search_products."), quantity: z.number().int().min(1).max(MAX_QTY).describe("Number of packs.") }))
          .min(1)
          .max(MAX_BASKET_LINES),
      }),
      annotations: READ_ONLY,
    },
    answer(prepareBasket),
  );

  return server;
}
