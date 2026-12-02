import request from "supertest";
import app, { JSON_BODY_LIMIT } from "../src/app";
import pool from "../src/config/db.config";

jest.setTimeout(30_000);

afterAll(async () => {
  await pool.end();
});

// S5693: los parsers globales tienen un tope explícito y chico.
describe("límite de body JSON/urlencoded", () => {
  it("el límite configurado es 100kb", () => {
    expect(JSON_BODY_LIMIT).toBe("100kb");
  });

  it("rechaza con 413 un JSON mayor al límite", async () => {
    const res = await request(app)
      .post("/api/v1/health")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ relleno: "x".repeat(101 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      error: "El cuerpo de la solicitud es demasiado grande",
    });
  });

  it("rechaza con 413 un urlencoded mayor al límite", async () => {
    const res = await request(app)
      .post("/api/v1/health")
      .set("Content-Type", "application/x-www-form-urlencoded")
      .send(`relleno=${"x".repeat(101 * 1024)}`);
    expect(res.status).toBe(413);
  });
});
