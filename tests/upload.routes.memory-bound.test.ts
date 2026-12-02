import type { RequestHandler } from "express";
import uploadRoutes from "../src/routes/upload.routes";
import { uploadConcurrencyLimiter } from "../src/middlewares/rate-limit.middleware";

// S5693: el límite de 10 MB de modelos es seguro porque la memoria bufferizada queda acotada
// globalmente por uploadConcurrencyLimiter, que debe correr ANTES de multer en cada ruta.
interface CapaRuta {
  route?: {
    path: string;
    stack: Array<{ handle: RequestHandler }>;
  };
}

function handlersDe(path: string): RequestHandler[] {
  const capa = (uploadRoutes.stack as CapaRuta[]).find(
    (l) => l.route?.path === path,
  );
  if (!capa?.route) throw new Error(`Ruta ${path} no encontrada`);
  return capa.route.stack.map((s) => s.handle);
}

describe("rutas de subida: memoria acotada antes de multer", () => {
  it.each(["/imagen", "/modelo"])(
    "%s aplica uploadConcurrencyLimiter antes de bufferizar con multer",
    (path) => {
      const handlers = handlersDe(path);
      const limiter = handlers.indexOf(uploadConcurrencyLimiter);
      const multer = handlers.findIndex((h) => h.name === "multerMiddleware");
      expect(limiter).toBeGreaterThanOrEqual(0);
      expect(multer).toBeGreaterThan(limiter);
    },
  );
});
