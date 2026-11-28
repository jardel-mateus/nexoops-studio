import assert from "node:assert/strict";
import test from "node:test";
import { __test, parsePrice } from "../src/application/catalog-import-service.js";

test("preço em formato brasileiro, americano e com símbolo", () => {
  assert.equal(parsePrice("R$ 1.234,56"), 1234.56);
  assert.equal(parsePrice("1,234.56"), 1234.56);
  assert.equal(parsePrice("19.9"), 19.9);
  assert.equal(parsePrice("19,90"), 19.9);
  assert.equal(parsePrice(25), 25);
  assert.equal(parsePrice("grátis"), null);
});

test("margem e arredondamento", () => {
  assert.equal(__test.applyMargin(10, 30, "NONE"), 13);
  assert.equal(__test.applyMargin(10, 30, "C90"), 13.9);
  assert.equal(__test.applyMargin(12.95, 0, "C90"), 13.9);
  assert.equal(__test.applyMargin(10, 0, "C99"), 10.99);
  assert.equal(__test.applyMargin(10.01, 0, "INT"), 11);
  assert.equal(__test.applyMargin(null, 30, "NONE"), 0);
});

test("lê produto de JSON-LD e de OpenGraph", () => {
  const base = new URL("https://loja.exemplo.com.br/produto/camiseta");
  const html = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Camiseta Azul","sku":"CAM-01","image":["/img/cam.jpg"],"category":"Roupas > Camisetas","offers":{"@type":"Offer","price":"59,90","priceCurrency":"BRL"}}</script></head></html>`;
  const [product] = __test.productsFromHtml(html, base);
  assert.equal(product?.name, "Camiseta Azul");
  assert.equal(product?.price, 59.9);
  assert.equal(product?.imageUrl, "https://loja.exemplo.com.br/img/cam.jpg");
  assert.equal(product?.category, "Camisetas");
  const og = `<meta property="og:title" content="Caneca"><meta property="product:price:amount" content="35.00"><meta property="og:image" content="https://cdn.x/caneca.png">`;
  assert.equal(__test.productsFromHtml(og, base)[0]?.price, 35);
});

test("bloqueia endereços da rede interna", () => {
  for (const address of ["127.0.0.1", "10.0.0.5", "192.168.1.10", "172.20.0.1", "169.254.1.1", "::1", "fd00::1", "::ffff:192.168.0.1"]) {
    assert.equal(__test.privateAddress(address), true, address);
  }
  for (const address of ["8.8.8.8", "200.147.67.142", "2804:14c::1"]) assert.equal(__test.privateAddress(address), false, address);
});
