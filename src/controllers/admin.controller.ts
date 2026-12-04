import { Request, Response, NextFunction } from "express";
import { adminService } from "../services/admin.service";
import { revisionService } from "../services/revision.service";
import { administradorService } from "../services/administrador.service";
import {
  ComprasAdminQuery,
  RevisionesQuery,
} from "../schemas/admin.schema";
import { CrearAdministradorDTO } from "../interfaces/admin.interface";

export const getResumen = async (
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    res.status(200).json({ data: await adminService.resumen() });
  } catch (error) {
    next(error);
  }
};

export const listarCompras = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { page, limit, estado, tipo, desde, hasta, q } =
      req.query as unknown as ComprasAdminQuery;
    res
      .status(200)
      .json(
        await adminService.listarCompras(
          { page, limit },
          { estado, tipo, desde, hasta, q },
        ),
      );
  } catch (error) {
    next(error);
  }
};

export const getCompra = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    res.status(200).json({ data: await adminService.getCompra(req.params.id) });
  } catch (error) {
    next(error);
  }
};

export const listarRevisionesPagos = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { page, limit, estado } = req.query as unknown as RevisionesQuery;
    res
      .status(200)
      .json(await revisionService.listarPagos({ page, limit }, estado));
  } catch (error) {
    next(error);
  }
};

export const listarRevisionesOrdenes = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { page, limit, estado } = req.query as unknown as RevisionesQuery;
    res
      .status(200)
      .json(await revisionService.listarOrdenes({ page, limit }, estado));
  } catch (error) {
    next(error);
  }
};

export const resolverRevisionPago = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const adminId = req.user?.id;
    if (!adminId) {
      res.status(401).json({ error: "No autorizado" });
      return;
    }
    const { nota } = req.body as { nota: string };
    const resultado = await revisionService.resolverPago(
      req.params.id,
      adminId,
      nota,
    );
    res.status(200).json({ message: "Revisión resuelta", ...resultado });
  } catch (error) {
    next(error);
  }
};

export const resolverRevisionOrden = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const adminId = req.user?.id;
    if (!adminId) {
      res.status(401).json({ error: "No autorizado" });
      return;
    }
    const { nota } = req.body as { nota: string };
    const resultado = await revisionService.resolverOrden(
      req.params.id,
      adminId,
      nota,
    );
    res.status(200).json({ message: "Revisión resuelta", ...resultado });
  } catch (error) {
    next(error);
  }
};

export const listarAdministradores = async (
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    res.status(200).json({ data: await administradorService.listar() });
  } catch (error) {
    next(error);
  }
};

export const crearAdministrador = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const adminId = req.user?.id;
    if (!adminId) {
      res.status(401).json({ error: "No autorizado" });
      return;
    }
    const admin = await administradorService.crear(
      req.body as CrearAdministradorDTO,
      adminId,
    );
    res.status(201).json({ message: "Administrador creado", data: admin });
  } catch (error) {
    next(error);
  }
};

export const revocarAdministrador = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const adminId = req.user?.id;
    if (!adminId) {
      res.status(401).json({ error: "No autorizado" });
      return;
    }
    const revocado = await administradorService.revocar(req.params.id, adminId);
    res
      .status(200)
      .json({ message: "Rol de administrador revocado", data: revocado });
  } catch (error) {
    next(error);
  }
};
