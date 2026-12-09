// Panel de administración (/admin). Todo exige la cookie de sesión y rol admin (releído de la DB).
// Montos siempre en centavos enteros de ARS.
const err = (description: string) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/ApiError" } },
  },
});

const ref = (nombre: string) => ({ $ref: `#/components/schemas/${nombre}` });
const json = (schema: object) => ({ "application/json": { schema } });
const ok = (description: string, schema: object) => ({
  description,
  content: json(schema),
});
const pathParam = (name: string, description: string) => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "string", format: "uuid" },
});
const query = (name: string, schema: object, description?: string) => ({
  name,
  in: "query",
  required: false,
  ...(description ? { description } : {}),
  schema,
});
const paginacion = [
  query("page", { type: "integer", default: 1, minimum: 1 }),
  query("limit", { type: "integer", default: 12, minimum: 1, maximum: 100 }),
];
const fechaQuery = (name: "desde" | "hasta") =>
  query(
    name,
    { type: "string", example: name === "desde" ? "2026-11-01" : "2026-11-30T23:59:59-03:00" },
    name === "desde"
      ? "Inclusivo. YYYY-MM-DD (UTC) o fecha-hora ISO 8601 con zona"
      : "Inclusivo. YYYY-MM-DD abarca el día completo (UTC); o fecha-hora ISO 8601 con zona",
  );
const paginado = (item: string) => ({
  type: "object",
  properties: {
    data: { type: "array", items: ref(item) },
    meta: ref("PaginationMeta"),
  },
});
const cookieSession = [{ cookieAuth: [] }];
const comunes = {
  401: err("Sesión (cookie mec3d_session) ausente o inválida"),
  403: err("Requiere rol admin"),
};
const fecha = { type: "string", format: "date-time" };
const fechaNull = { ...fecha, nullable: true };
const uuid = { type: "string", format: "uuid" };
const uuidNull = { ...uuid, nullable: true };
const entero = { type: "integer" };
const usuarioRef = ref("AdminUsuarioRef");
const usuarioRefNull = { allOf: [usuarioRef], nullable: true };
const estadosCompra = [
  "pendiente_pago",
  "pagada",
  "completada",
  "reembolsada",
  "cancelada",
];
const estadosPago = ["pendiente", "aprobado", "rechazado", "reembolsado"];
const estadosOrden = [
  "solicitado",
  "en_negociacion",
  "trato_cerrado",
  "confirmada",
  "en_disputa",
  "rechazado",
  "cancelado",
  "completado",
];
const motivosNoPagable = [
  "en_retencion",
  "cuenta_no_configurada",
  "cuenta_en_cooldown",
];
const notaBody = {
  required: true,
  content: json({
    type: "object",
    required: ["nota"],
    properties: { nota: { type: "string", minLength: 1, maxLength: 1000 } },
  }),
};

export const adminSchemaDoc = {
  AdminUsuarioRef: {
    type: "object",
    properties: { id: uuid, email: { type: "string" } },
  },
  AdminUsuarioRefUsername: {
    type: "object",
    properties: {
      id: uuid,
      email: { type: "string" },
      username: { type: "string", nullable: true },
    },
  },
  AdminResolucionRevision: {
    type: "object",
    nullable: true,
    properties: { admin: usuarioRef, resueltaEn: fecha, nota: { type: "string" } },
  },
  AdminResumen: {
    type: "object",
    properties: {
      totalCobradoCentavos: entero,
      pagosAprobados: entero,
      comisionesPlataformaCentavos: entero,
      retenidoCentavos: entero,
      pendientePayoutCentavos: entero,
      pendientePayoutPagableCentavos: entero,
      pagadoCentavos: entero,
      disputasAbiertas: entero,
      reembolsosPendientes: entero,
      pagosEnRevision: entero,
      ordenesEnRevision: entero,
      generadoEn: fecha,
    },
  },
  AdminCompra: {
    type: "object",
    properties: {
      id: uuid,
      fecha: fechaNull,
      tipo: { type: "string", enum: ["descarga", "fabricacion"] },
      estado: { type: "string", enum: estadosCompra },
      montoCentavos: { type: "integer", nullable: true },
      moneda: { type: "string", example: "ARS" },
      comprador: usuarioRef,
      disenador: ref("AdminUsuarioRefUsername"),
      diseno: {
        type: "object",
        properties: { id: uuid, titulo: { type: "string" } },
      },
      ultimoPago: {
        type: "object",
        nullable: true,
        properties: { id: uuid, estado: { type: "string", enum: estadosPago } },
      },
      ordenActiva: {
        type: "object",
        nullable: true,
        description: "Orden con trato cerrado o más avanzada (a lo sumo una)",
        properties: {
          id: uuid,
          estado: { type: "string", enum: estadosOrden },
          fabricante: usuarioRef,
        },
      },
    },
  },
  AdminPago: {
    type: "object",
    description: "Nunca incluye la respuesta cruda de Mercado Pago",
    properties: {
      id: uuid,
      ordenId: uuidNull,
      mpPaymentId: { type: "string", nullable: true },
      mpPreferenceId: { type: "string", nullable: true },
      estado: { type: "string", enum: estadosPago },
      montoCentavos: entero,
      moneda: { type: "string" },
      mpStatus: { type: "string", nullable: true },
      mpStatusDetail: { type: "string", nullable: true },
      reembolsoPendiente: { type: "boolean" },
      motivoReembolso: { type: "string", nullable: true },
      mpRefundId: { type: "string", nullable: true },
      aprobadoEn: fechaNull,
      reembolsadoEn: fechaNull,
      revision: {
        type: "object",
        properties: {
          enRevision: { type: "boolean", description: "Marcado y sin resolver" },
          motivo: { type: "string", nullable: true },
          payoutsPagadosAlReembolsar: entero,
          resolucion: ref("AdminResolucionRevision"),
        },
      },
      creadoEn: fecha,
      actualizadoEn: fecha,
    },
  },
  AdminMovimiento: {
    type: "object",
    properties: {
      id: uuid,
      pagoId: uuid,
      ordenId: uuidNull,
      tipo: {
        type: "string",
        enum: [
          "retencion",
          "comision_plataforma",
          "regalia_disenador",
          "pago_fabricante",
          "pago_disenador",
          "reembolso",
        ],
      },
      estado: {
        type: "string",
        enum: ["retenido", "liberado", "pendiente_payout", "pagado", "reembolsado"],
      },
      montoCentavos: entero,
      usuario: { ...usuarioRefNull, description: "null = plataforma" },
      payoutReferencia: { type: "string", nullable: true },
      payoutDestino: { type: "string", nullable: true },
      payoutAdmin: usuarioRefNull,
      payoutLoteId: uuidNull,
      creadoEn: fecha,
      liberadoEn: fechaNull,
      liberableDesde: fechaNull,
      pagadoEn: fechaNull,
    },
  },
  AdminOrden: {
    type: "object",
    properties: {
      id: uuid,
      estado: { type: "string", enum: estadosOrden },
      fabricante: usuarioRef,
      precioAcordado: { type: "number", nullable: true, description: "Pesos" },
      creadoEn: fecha,
      cerradoEn: fechaNull,
      confirmadaEn: fechaNull,
      entregadoEn: fechaNull,
      disputa: {
        type: "object",
        nullable: true,
        properties: {
          motivo: { type: "string" },
          abiertaPor: usuarioRefNull,
          abiertaEn: fechaNull,
          resolucion: {
            type: "string",
            nullable: true,
            enum: ["liberar_fabricante", "reembolsar_comprador"],
          },
          resueltaPor: usuarioRefNull,
          resueltaEn: fechaNull,
          nota: { type: "string", nullable: true },
        },
      },
      revision: {
        type: "object",
        properties: {
          enRevision: { type: "boolean" },
          motivo: { type: "string", nullable: true },
          desde: fechaNull,
          resolucion: ref("AdminResolucionRevision"),
        },
      },
    },
  },
  AdminCompraDetalle: {
    allOf: [
      ref("AdminCompra"),
      {
        type: "object",
        properties: {
          material: { type: "string", nullable: true },
          pagadaEn: fechaNull,
          canceladaEn: fechaNull,
          entregaConfirmada: { type: "boolean" },
          entregadoEn: fechaNull,
          fondosLiberados: { type: "boolean" },
          fondosLiberadosEn: fechaNull,
          pagos: { type: "array", items: ref("AdminPago") },
          movimientos: { type: "array", items: ref("AdminMovimiento") },
          ordenes: { type: "array", items: ref("AdminOrden") },
        },
      },
    ],
  },
  AdminPayoutsPorVendedor: {
    type: "object",
    properties: {
      usuario: {
        type: "object",
        properties: {
          id: uuid,
          email: { type: "string" },
          username: { type: "string", nullable: true },
          cuentaMercadopago: { type: "string", nullable: true },
        },
      },
      cuentaEnCooldown: { type: "boolean" },
      cuentaHabilitadaDesde: fechaNull,
      cantidad: entero,
      totalCentavos: entero,
      pagableCentavos: entero,
      movimientosPagables: {
        type: "array",
        items: uuid,
        description: "Ids listos para POST /admin/payouts/lote",
      },
      movimientosNoPagables: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: uuid,
            montoCentavos: entero,
            motivos: {
              type: "array",
              items: { type: "string", enum: motivosNoPagable },
            },
          },
        },
      },
      movimientos: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: uuid,
            tipo: { type: "string" },
            montoCentavos: entero,
            compraId: uuid,
            ordenId: uuidNull,
            liberadoEn: fechaNull,
            liberableDesde: fechaNull,
            pagable: { type: "boolean" },
            motivos: {
              type: "array",
              items: { type: "string", enum: motivosNoPagable },
            },
          },
        },
      },
    },
  },
  AdminPayoutLote: {
    type: "object",
    properties: {
      id: uuid,
      referencia: { type: "string" },
      destino: { type: "string", description: "Cuenta MP auditada al pagar" },
      montoTotalCentavos: entero,
      cantidad: entero,
      creadoEn: fecha,
      usuario: ref("AdminUsuarioRefUsername"),
      admin: usuarioRef,
      movimientos: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: uuid,
            tipo: { type: "string" },
            estado: { type: "string", enum: ["pagado"] },
            montoCentavos: entero,
            compraId: uuid,
            ordenId: uuidNull,
            pagadoEn: fecha,
          },
        },
      },
    },
  },
  AdminPayoutHistorial: {
    type: "object",
    properties: {
      id: { ...uuid, description: "Id del movimiento" },
      tipo: { type: "string" },
      montoCentavos: entero,
      compraId: uuid,
      ordenId: uuidNull,
      pagadoEn: fecha,
      referencia: { type: "string" },
      destino: { type: "string" },
      loteId: uuidNull,
      vendedor: ref("AdminUsuarioRefUsername"),
      admin: usuarioRefNull,
    },
  },
  AdminRevisionPago: {
    type: "object",
    properties: {
      id: uuid,
      compraId: uuid,
      ordenId: uuidNull,
      estado: { type: "string", enum: estadosPago },
      montoCentavos: entero,
      moneda: { type: "string" },
      mpStatus: { type: "string", nullable: true },
      reembolsoPendiente: { type: "boolean" },
      motivo: {
        type: "string",
        nullable: true,
        example: "refund_parcial_en_mp",
      },
      payoutsPagadosAlReembolsar: entero,
      creadoEn: fecha,
      actualizadoEn: fecha,
      compra: {
        type: "object",
        properties: {
          id: uuid,
          estado: { type: "string", enum: estadosCompra },
          tipo: { type: "string", enum: ["descarga", "fabricacion"] },
          montoCentavos: { type: "integer", nullable: true },
        },
      },
      comprador: usuarioRef,
      disenador: usuarioRef,
      resolucion: ref("AdminResolucionRevision"),
    },
  },
  AdminRevisionOrden: {
    type: "object",
    properties: {
      id: uuid,
      compraId: uuid,
      estado: { type: "string", enum: estadosOrden },
      precioAcordado: { type: "number", nullable: true, description: "Pesos" },
      motivo: { type: "string", nullable: true, example: "entrega_vencida" },
      revisionDesde: fechaNull,
      confirmadaEn: fechaNull,
      compra: {
        type: "object",
        properties: {
          id: uuid,
          estado: { type: "string", enum: estadosCompra },
          montoCentavos: { type: "integer", nullable: true },
        },
      },
      comprador: usuarioRef,
      fabricante: usuarioRef,
      resolucion: ref("AdminResolucionRevision"),
    },
  },
  AdminDisputa: {
    type: "object",
    properties: {
      ordenId: uuid,
      compraId: uuid,
      compradorId: uuid,
      compradorEmail: { type: "string", nullable: true },
      fabricanteId: uuid,
      fabricanteEmail: { type: "string", nullable: true },
      estadoOrden: { type: "string", enum: estadosOrden },
      estadoCompra: { type: "string", enum: estadosCompra },
      montoCentavos: { type: "integer", nullable: true },
      motivo: { type: "string", nullable: true },
      abiertaPor: uuidNull,
      abiertaEn: fechaNull,
      resolucion: {
        type: "string",
        nullable: true,
        enum: ["liberar_fabricante", "reembolsar_comprador"],
      },
      resueltaPor: uuidNull,
      resueltaPorEmail: { type: "string", nullable: true },
      resueltaEn: fechaNull,
      nota: { type: "string", nullable: true },
    },
  },
  AdminAdministrador: {
    type: "object",
    properties: {
      id: uuid,
      email: { type: "string" },
      username: { type: "string", nullable: true },
      creadoEn: fecha,
      creadoPor: usuarioRefNull,
    },
  },
};

const revisionPaths = (
  recurso: "pagos" | "ordenes",
  item: string,
  etiqueta: string,
) => ({
  [`/admin/revisiones/${recurso}`]: {
    get: {
      tags: ["Admin"],
      summary: `${etiqueta} marcados para revisión admin`,
      description:
        "pendientes = marcados y sin resolver (más antiguos primero); resueltas = ya revisados (más recientes primero).",
      security: cookieSession,
      parameters: [
        ...paginacion,
        query("estado", {
          type: "string",
          enum: ["pendientes", "resueltas"],
          default: "pendientes",
        }),
      ],
      responses: {
        200: ok("Listado paginado", paginado(item)),
        400: err("Query inválida"),
        ...comunes,
      },
    },
  },
  [`/admin/revisiones/${recurso}/{id}/resolver`]: {
    post: {
      tags: ["Admin"],
      summary: `Marcar como revisado (${etiqueta.toLowerCase()})`,
      description:
        "Solo registra quién, cuándo y la nota: NUNCA mueve fondos ni cambia estados. Idempotente con la misma nota (idempotente=true). Si el sistema vuelve a marcar la revisión (nueva anomalía o, en órdenes, otro plazo de entrega vencido) se reabre y la resolución se limpia.",
      security: cookieSession,
      parameters: [pathParam("id", "ID del recurso")],
      requestBody: notaBody,
      responses: {
        200: ok("Revisión resuelta", {
          type: "object",
          properties: {
            message: { type: "string" },
            idempotente: { type: "boolean" },
            data: ref(item),
          },
        }),
        400: err("Datos inválidos"),
        ...comunes,
        404: err("No encontrado"),
        409: err(
          "NO_EN_REVISION (no está marcado) | REVISION_YA_RESUELTA (resuelta con otra nota)",
        ),
      },
    },
  },
});

export const adminPaths = {
  "/admin/resumen": {
    get: {
      tags: ["Admin"],
      summary: "KPIs del panel",
      security: cookieSession,
      responses: {
        200: ok("Resumen", {
          type: "object",
          properties: { data: ref("AdminResumen") },
        }),
        ...comunes,
      },
    },
  },
  "/admin/compras": {
    get: {
      tags: ["Admin"],
      summary: "Listado de compras con filtros",
      description: "Ordenado por fecha descendente.",
      security: cookieSession,
      parameters: [
        ...paginacion,
        query("estado", { type: "string", enum: estadosCompra }),
        query("tipo", { type: "string", enum: ["descarga", "fabricacion"] }),
        fechaQuery("desde"),
        fechaQuery("hasta"),
        query(
          "q",
          { type: "string", maxLength: 100 },
          "Subcadena (sin distinguir mayúsculas) en email del comprador, email/username del diseñador o título del diseño",
        ),
      ],
      responses: {
        200: ok("Listado paginado", paginado("AdminCompra")),
        400: err("Query inválida"),
        ...comunes,
      },
    },
  },
  "/admin/compras/{id}": {
    get: {
      tags: ["Admin"],
      summary: "Detalle de una compra: pagos, ledger y órdenes",
      security: cookieSession,
      parameters: [pathParam("id", "ID de la compra")],
      responses: {
        200: ok("Detalle", {
          type: "object",
          properties: { data: ref("AdminCompraDetalle") },
        }),
        400: err("ID inválido"),
        ...comunes,
        404: err("Compra no encontrada"),
      },
    },
  },
  "/admin/payouts/pendientes/por-vendedor": {
    get: {
      tags: ["Admin"],
      summary: "Payouts pendientes agrupados por vendedor",
      description:
        "Paginado por vendedor (el que espera hace más tiempo primero). movimientosPagables son los ids que se pueden enviar ya a POST /admin/payouts/lote (máx. 100 por lote).",
      security: cookieSession,
      parameters: paginacion,
      responses: {
        200: ok("Listado paginado", paginado("AdminPayoutsPorVendedor")),
        400: err("Query inválida"),
        ...comunes,
      },
    },
  },
  "/admin/payouts/lote": {
    post: {
      tags: ["Admin"],
      summary: "Registrar UNA transferencia que cubre varios payouts de un vendedor",
      description:
        "Todo o nada. Todos los movimientos deben ser del mismo vendedor, estar pendiente_payout, fuera de retención, con cuenta MP configurada y sin cooldown. Idempotente: la misma referencia con exactamente los mismos movimientos devuelve el lote existente (200, idempotente=true).",
      security: cookieSession,
      requestBody: {
        required: true,
        content: json({
          type: "object",
          required: ["movimientoIds", "referencia"],
          properties: {
            movimientoIds: {
              type: "array",
              items: uuid,
              minItems: 1,
              maxItems: 100,
              uniqueItems: true,
            },
            referencia: { type: "string", minLength: 1, maxLength: 255 },
          },
        }),
      },
      responses: {
        201: ok("Lote registrado", {
          type: "object",
          properties: {
            message: { type: "string" },
            idempotente: { type: "boolean", enum: [false] },
            data: ref("AdminPayoutLote"),
          },
        }),
        200: ok("Lote ya registrado (idempotente)", {
          type: "object",
          properties: {
            message: { type: "string" },
            idempotente: { type: "boolean", enum: [true] },
            data: ref("AdminPayoutLote"),
          },
        }),
        400: err("Datos inválidos"),
        ...comunes,
        404: err("Algún movimiento no existe"),
        409: err(
          "code: REFERENCIA_EN_USO | VENDEDORES_DISTINTOS | PAYOUT_YA_PAGADO | NO_PENDIENTE | EN_RETENCION | CUENTA_NO_CONFIGURADA | CUENTA_EN_COOLDOWN",
        ),
      },
    },
  },
  "/admin/payouts/historial": {
    get: {
      tags: ["Admin"],
      summary: "Historial de payouts pagados",
      description: "Un ítem por movimiento pagado (individual o en lote), del más reciente al más antiguo.",
      security: cookieSession,
      parameters: [
        ...paginacion,
        query("usuarioId", uuid, "Vendedor"),
        fechaQuery("desde"),
        fechaQuery("hasta"),
        query(
          "referencia",
          { type: "string", maxLength: 255 },
          "Subcadena, sin distinguir mayúsculas",
        ),
      ],
      responses: {
        200: ok("Listado paginado", paginado("AdminPayoutHistorial")),
        400: err("Query inválida"),
        ...comunes,
      },
    },
  },
  "/admin/pagos/reconciliar": {
    post: {
      tags: ["Admin"],
      summary: "Reconciliar contra MP las compras con pagos sin confirmar",
      description:
        "Revisa compras pendiente_pago (y canceladas con un intento rechazado) con intentos recientes, por si se perdió el webhook.",
      security: cookieSession,
      responses: {
        200: ok("Resumen", {
          type: "object",
          properties: {
            revisadas: entero,
            acreditados: entero,
            errores: entero,
          },
        }),
        ...comunes,
      },
    },
  },
  "/admin/disputas": {
    get: {
      tags: ["Admin"],
      summary: "Disputas abiertas o resueltas",
      security: cookieSession,
      parameters: [
        ...paginacion,
        query("estado", {
          type: "string",
          enum: ["abiertas", "resueltas"],
          default: "abiertas",
        }),
      ],
      responses: {
        200: ok("Listado paginado", paginado("AdminDisputa")),
        400: err("Query inválida"),
        ...comunes,
      },
    },
  },
  "/admin/disputas/{ordenId}/resolver": {
    post: {
      tags: ["Admin"],
      summary: "Resolver una disputa (libera al fabricante o reembolsa al comprador)",
      description:
        "Transaccional e idempotente: repetir la misma resolución no mueve fondos (idempotente=true); otra resolución sobre una disputa ya resuelta es 409.",
      security: cookieSession,
      parameters: [pathParam("ordenId", "ID de la orden en disputa")],
      requestBody: {
        required: true,
        content: json({
          type: "object",
          required: ["resolucion", "nota"],
          properties: {
            resolucion: {
              type: "string",
              enum: ["liberar_fabricante", "reembolsar_comprador"],
            },
            nota: { type: "string", minLength: 1, maxLength: 1000 },
          },
        }),
      },
      responses: {
        200: ok("Disputa resuelta", {
          type: "object",
          properties: {
            message: { type: "string" },
            orden: { type: "object" },
            resolucion: {
              type: "string",
              enum: ["liberar_fabricante", "reembolsar_comprador"],
            },
            idempotente: { type: "boolean" },
            reembolso: {
              type: "string",
              enum: ["no_aplica", "reembolsado", "pendiente"],
            },
            payoutsYaPagados: entero,
          },
        }),
        400: err("Datos inválidos"),
        ...comunes,
        404: err("Orden no encontrada"),
        409: err("La orden no está en disputa o ya se resolvió distinto"),
      },
    },
  },
  ...revisionPaths("pagos", "AdminRevisionPago", "Pagos"),
  ...revisionPaths("ordenes", "AdminRevisionOrden", "Órdenes"),
  "/admin/administradores": {
    get: {
      tags: ["Admin"],
      summary: "Listar administradores",
      security: cookieSession,
      responses: {
        200: ok("Administradores (sin paginar)", {
          type: "object",
          properties: {
            data: { type: "array", items: ref("AdminAdministrador") },
          },
        }),
        ...comunes,
      },
    },
    post: {
      tags: ["Admin"],
      summary: "Crear una cuenta NUEVA con rol admin",
      description:
        "Nunca promueve un usuario existente. Mismas reglas de email y contraseña que el registro.",
      security: cookieSession,
      requestBody: {
        required: true,
        content: json({
          type: "object",
          required: ["email", "password"],
          properties: {
            email: { type: "string", format: "email", maxLength: 255 },
            password: {
              type: "string",
              minLength: 8,
              maxLength: 72,
              description: "Al menos una mayúscula y un número",
            },
            username: {
              type: "string",
              minLength: 3,
              maxLength: 30,
              pattern: "^\\w+$",
            },
          },
        }),
      },
      responses: {
        201: ok("Administrador creado", {
          type: "object",
          properties: {
            message: { type: "string" },
            data: ref("AdminAdministrador"),
          },
        }),
        400: err("Datos inválidos"),
        ...comunes,
        409: err("El email o el username ya están registrados"),
      },
    },
  },
  "/admin/administradores/{id}/revocar": {
    post: {
      tags: ["Admin"],
      summary: "Revocar el rol admin (pasa a comprador)",
      description:
        "Efecto inmediato: requireAdmin relee el rol de la DB en cada request. No se puede revocar el propio rol ni al último admin.",
      security: cookieSession,
      parameters: [pathParam("id", "ID del administrador")],
      responses: {
        200: ok("Rol revocado", {
          type: "object",
          properties: {
            message: { type: "string" },
            data: {
              type: "object",
              properties: {
                id: uuid,
                email: { type: "string" },
                rolPrincipal: { type: "string", enum: ["comprador"] },
              },
            },
          },
        }),
        400: err("ID inválido"),
        401: comunes[401],
        403: err("Requiere rol admin | code AUTO_REVOCACION"),
        404: err("Usuario no encontrado"),
        409: err("code: NO_ES_ADMIN | ULTIMO_ADMIN"),
      },
    },
  },
};
