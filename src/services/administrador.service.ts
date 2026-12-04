import bcrypt from "bcrypt";
import {
  Administrador,
  AdministradorRevocado,
  AdministradorRow,
  CrearAdministradorDTO,
} from "../interfaces/admin.interface";
import { userRepository } from "../repositories/user.repository";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../errors/app-error";
import { SALT_ROUNDS } from "../utils/password.util";
import { withTransaction } from "../utils/transaction.util";

const EMAIL_TAKEN_MESSAGE = "El email ya está registrado";
const USERNAME_TAKEN_MESSAGE = "El nombre de usuario no está disponible";

function mapAdministrador(row: AdministradorRow): Administrador {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    creadoEn: row.creado_en,
    creadoPor:
      row.creado_por_admin_id && row.creado_por_email
        ? { id: row.creado_por_admin_id, email: row.creado_por_email }
        : null,
  };
}

// Carrera entre el chequeo y el INSERT (mismo criterio que authService.register).
function mapUniqueViolation(error: unknown): ConflictError | null {
  const { code, constraint } = (error ?? {}) as {
    code?: string;
    constraint?: string;
  };
  if (code !== "23505") return null;
  if (constraint?.includes("username")) {
    return new ConflictError(USERNAME_TAKEN_MESSAGE);
  }
  return new ConflictError(EMAIL_TAKEN_MESSAGE);
}

// Gestión de administradores desde el panel. El autoservicio (usuarioService.changeRol) sigue
// sin poder tocar el rol admin: solo otro admin lo otorga (cuenta nueva) o lo revoca.
export const administradorService = {
  async listar(): Promise<Administrador[]> {
    return (await userRepository.listarAdmins()).map(mapAdministrador);
  },

  // Siempre crea una cuenta NUEVA con rol admin; nunca promueve un usuario existente.
  async crear(
    data: CrearAdministradorDTO,
    creadoPorAdminId: string,
  ): Promise<Administrador> {
    // Normalización idéntica a authService.register.
    const email = data.email.trim().toLowerCase();
    if (await userRepository.findByEmail(email)) {
      throw new ConflictError(EMAIL_TAKEN_MESSAGE);
    }
    const username = data.username ?? null;
    if (username && (await userRepository.isUsernameTaken(username))) {
      throw new ConflictError(USERNAME_TAKEN_MESSAGE);
    }
    const passwordHash = await bcrypt.hash(data.password, SALT_ROUNDS);
    try {
      const row = await userRepository.crearAdmin({
        email,
        username,
        passwordHash,
        creadoPorAdminId,
      });
      return mapAdministrador(row);
    } catch (error) {
      throw mapUniqueViolation(error) ?? error;
    }
  },

  // Pasa el rol a 'comprador'. Bloquea todas las filas admin (orden por id) para que dos
  // admins revocándose mutuamente no dejen la plataforma sin administradores: el segundo ve
  // el estado ya actualizado (y, si fue revocado, deja de poder actuar).
  async revocar(
    adminObjetivoId: string,
    actorId: string,
  ): Promise<AdministradorRevocado> {
    if (adminObjetivoId === actorId) {
      throw new AppError(
        "No podés revocar tu propio rol de administrador",
        403,
        true,
        "AUTO_REVOCACION",
      );
    }
    return withTransaction(async (client) => {
      const admins = await userRepository.lockAdmins(client);
      const objetivo = admins.find((a) => a.id === adminObjetivoId);
      // Nunca dejar la plataforma sin admins. Con actor != objetivo solo ocurre en la carrera de
      // dos admins revocándose mutuamente: el segundo ve que el objetivo es el único que queda.
      if (objetivo && admins.length <= 1) {
        throw new ConflictError(
          "No se puede revocar al último administrador",
          "ULTIMO_ADMIN",
        );
      }
      if (!admins.some((a) => a.id === actorId)) {
        throw new ForbiddenError("Acceso denegado");
      }
      if (!objetivo) {
        if (await userRepository.existeUsuario(client, adminObjetivoId)) {
          throw new ConflictError(
            "El usuario no es administrador",
            "NO_ES_ADMIN",
          );
        }
        throw new NotFoundError("Usuario no encontrado");
      }
      const actualizado = await userRepository.updateRol(
        adminObjetivoId,
        "comprador",
        client,
      );
      if (!actualizado) throw new NotFoundError("Usuario no encontrado");
      return {
        id: objetivo.id,
        email: objetivo.email,
        rolPrincipal: "comprador",
      };
    });
  },
};
