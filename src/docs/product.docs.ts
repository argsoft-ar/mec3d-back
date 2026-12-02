export const productPaths = {
  "/productos": {
    get: {
      tags: ["Productos"],
      summary: "Listado público de productos: paginación, búsqueda, filtros y orden",
      description:
        "Solo diseños activos; nunca incluye archivoUrl. Todos los filtros son opcionales y se combinan con AND. Un query param vacío (p. ej. `q=` o `precioMin=`) equivale a no enviarlo. El orden siempre desempata por id, así que las páginas son deterministas. Si `page` excede la última página, `data` viene vacío y `meta.total` sigue siendo el total real.",
      parameters: [
        {
          name: "page",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 100000, default: 1 },
          description: "Número de página",
        },
        {
          name: "limit",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 12 },
          description: "Cantidad de productos por página",
        },
        {
          name: "q",
          in: "query",
          schema: { type: "string", minLength: 2, maxLength: 100 },
          description:
            "Búsqueda libre (subcadena) en título y descripción, sin distinguir mayúsculas ni tildes (\"engranaje\" encuentra \"Engranaje\" y \"diseno\" encuentra \"Diseño\"). Se normaliza (Unicode NFKC) y se recorta (trim); vacío o solo espacios se ignora. Tras normalizar debe tener entre 2 y 100 caracteres (1 solo carácter responde 400). %, _ y \\ (incluidas sus variantes Unicode como ％ o ＿) se buscan literalmente. Las requests con q tienen un límite propio por IP de 60 por minuto (429 al superarlo); sin q no aplica.",
        },
        {
          name: "categoria",
          in: "query",
          schema: { type: "string", minLength: 1, maxLength: 100 },
          description:
            "Nombre de la categoría del catálogo (sin distinguir mayúsculas). Una categoría inexistente devuelve una lista vacía.",
        },
        {
          name: "precioMin",
          in: "query",
          schema: { type: "number", minimum: 0, maximum: 99999999.99 },
          description: "Precio base mínimo en pesos, inclusive (hasta 2 decimales)",
        },
        {
          name: "precioMax",
          in: "query",
          schema: { type: "number", minimum: 0, maximum: 99999999.99 },
          description:
            "Precio base máximo en pesos, inclusive (hasta 2 decimales). Debe ser >= precioMin.",
        },
        {
          name: "ratingMin",
          in: "query",
          schema: { type: "number", minimum: 0, maximum: 5 },
          description: "Rating mínimo, inclusive (0 a 5, hasta 2 decimales)",
        },
        {
          name: "disenadorId",
          in: "query",
          schema: { type: "string", format: "uuid" },
          description:
            "Solo los diseños de este diseñador (id de usuario; ver GET /productos/disenadores/por-nombre/{nombre}/resumen para obtenerlo desde el nombre). Combinable con el resto de los filtros.",
        },
        {
          name: "sortBy",
          in: "query",
          schema: {
            type: "string",
            enum: ["recientes", "price_asc", "price_desc", "rating", "downloads"],
            default: "recientes",
          },
          description:
            "recientes: más nuevos primero · price_asc / price_desc: por precio base · rating: mejor puntuados primero · downloads: más descargados primero",
        },
      ],
      responses: {
        200: {
          description: "Lista de productos paginada",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/PaginatedProductResponse",
              },
            },
          },
        },
        400: {
          description:
            "Query inválida (page/limit fuera de rango, q de 1 carácter o > 100 caracteres, precios o rating no numéricos/fuera de rango, precioMin > precioMax, sortBy desconocido, disenadorId no UUID)",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        429: {
          description:
            "Demasiadas búsquedas (límite por IP de 60 por minuto, solo para requests con q)",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
      },
    },
    post: {
      tags: ["Productos"],
      summary: "Crear un nuevo producto",
      security: [{ cookieAuth: [] }],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/CreateProductDTO",
            },
          },
        },
      },
      responses: {
        201: {
          description: "Producto creado exitosamente",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  message: { type: "string" },
                  data: { $ref: "#/components/schemas/Product" },
                },
              },
            },
          },
        },
        401: {
          description: "No autorizado",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/ApiError",
              },
            },
          },
        },
      },
    },
  },
  "/productos/mis-disenos": {
    get: {
      tags: ["Productos"],
      summary: "Obtener mis productos como diseñador (paginado)",
      description:
        "Diseños activos del usuario autenticado, del más reciente al más viejo (incluye archivoUrl). Misma forma paginada que GET /productos. Respuesta con Cache-Control: private, no-store.",
      security: [{ cookieAuth: [] }],
      parameters: [
        {
          name: "page",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 100000, default: 1 },
          description: "Número de página",
        },
        {
          name: "limit",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 12 },
          description: "Cantidad de productos por página",
        },
      ],
      responses: {
        200: {
          description: "Página de mis productos",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/PaginatedProductResponse",
              },
            },
          },
        },
        400: {
          description: "page o limit inválidos",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        401: {
          description: "No autorizado",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/ApiError",
              },
            },
          },
        },
      },
    },
  },
  "/productos/mis-disenos/{id}": {
    get: {
      tags: ["Productos"],
      summary: "Obtener un diseño propio (incluye archivoUrl)",
      description:
        "Para el formulario de edición. Responde 404 tanto si el diseño no existe, está eliminado o pertenece a otro usuario (no revela diseños ajenos). Respuesta con Cache-Control: private, no-store.",
      security: [{ cookieAuth: [] }],
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        200: {
          description: "El diseño propio",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/OwnProduct" },
            },
          },
        },
        400: {
          description: "El id no es un UUID válido",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        401: {
          description: "No autorizado",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        404: {
          description: "No existe, está eliminado o no es del usuario",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
      },
    },
  },
  "/productos/disenadores/{disenadorId}/resumen": {
    get: {
      tags: ["Productos"],
      summary: "Resumen público de un diseñador",
      description:
        "Datos públicos del diseñador y totales sobre sus diseños activos (una sola consulta agregada). Para listar sus diseños usar GET /productos?disenadorId={disenadorId}.",
      parameters: [
        {
          name: "disenadorId",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        200: {
          description: "Resumen del diseñador",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/DesignerResumen" },
            },
          },
        },
        400: {
          description: "disenadorId no es un UUID válido",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        404: {
          description: "El usuario no existe o no tiene diseños públicos",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
      },
    },
  },
  "/productos/disenadores/por-nombre/{nombre}/resumen": {
    get: {
      tags: ["Productos"],
      summary: "Resumen público de un diseñador por su nombre (username)",
      description:
        "El nombre público del diseñador (Product.designer.name) es su username, único sin distinguir mayúsculas (uq_usuarios_username_lower), así que la búsqueda es exacta e insensible a mayúsculas. Devuelve la misma forma que /disenadores/{disenadorId}/resumen; con designer.id se listan sus diseños vía GET /productos?disenadorId=. Los diseñadores sin username (mostrados como \"Anónimo\") no son buscables por nombre. Si en una base legacy el índice único no pudo crearse (usernames duplicados ignorando mayúsculas), se devuelve deterministamente el usuario más antiguo.",
      parameters: [
        {
          name: "nombre",
          in: "path",
          required: true,
          schema: { type: "string", minLength: 1, maxLength: 30 },
          description: "username del diseñador (URL-encoded)",
        },
      ],
      responses: {
        200: {
          description: "Resumen del diseñador",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/DesignerResumen" },
            },
          },
        },
        400: {
          description: "Nombre vacío o de más de 30 caracteres",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        404: {
          description: "No hay usuario con ese nombre o no tiene diseños públicos",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
      },
    },
  },
  "/productos/{id}/preview-publico": {
    get: {
      tags: ["Productos"],
      summary: "Vista previa 3D degradada (pública, sin login)",
      description:
        "Devuelve una URL firmada de vida corta de un STL simplificado (pocos miles de triángulos). Nunca expone el archivo original. 404 si el diseño no existe, está eliminado, es un plano técnico o aún no tiene preview.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        200: {
          description: "URL firmada del preview degradado",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  url: { type: "string", format: "uri" },
                  expiresIn: {
                    type: "integer",
                    description: "Segundos de vigencia de la URL",
                    example: 300,
                  },
                  format: { type: "string", enum: ["stl"] },
                },
              },
            },
          },
        },
        400: {
          description: "El id no es un UUID válido",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        404: {
          description:
            "Diseño inexistente, eliminado, plano técnico o sin preview",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        429: {
          description: "Demasiadas solicitudes",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
      },
    },
  },
  "/productos/{id}": {
    get: {
      tags: ["Productos"],
      summary: "Obtener un producto por id (público)",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        200: {
          description: "Producto (misma forma que cada ítem del listado)",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/Product" },
            },
          },
        },
        400: {
          description: "El id no es un UUID válido",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
        404: {
          description: "Producto no encontrado o eliminado",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ApiError" },
            },
          },
        },
      },
    },
    put: {
      tags: ["Productos"],
      summary: "Actualizar un producto completo",
      security: [{ cookieAuth: [] }],
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/CreateProductDTO",
            },
          },
        },
      },
      responses: {
        200: {
          description: "Producto actualizado",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  message: { type: "string" },
                  data: { $ref: "#/components/schemas/Product" },
                },
              },
            },
          },
        },
        403: {
          description: "No autorizado para modificar este producto",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/ApiError",
              },
            },
          },
        },
        404: {
          description: "Producto no encontrado",
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/ApiError",
              },
            },
          },
        },
      },
    },
    patch: {
      tags: ["Productos"],
      summary: "Actualizar parcialmente un producto",
      security: [{ cookieAuth: [] }],
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/PartialUpdateProductDTO",
            },
          },
        },
      },
      responses: {
        200: {
          description: "Producto modificado",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  message: { type: "string" },
                  data: { $ref: "#/components/schemas/Product" },
                },
              },
            },
          },
        },
        403: {
          description: "No autorizado para modificar este producto",
        },
        404: {
          description: "Producto no encontrado",
        },
      },
    },
    delete: {
      tags: ["Productos"],
      summary: "Eliminar un producto",
      security: [{ cookieAuth: [] }],
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        200: {
          description: "Producto eliminado exitosamente",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  message: { type: "string" },
                },
              },
            },
          },
        },
        403: {
          description: "No autorizado para eliminar este producto",
        },
        404: {
          description: "Producto no encontrado",
        },
      },
    },
  },
};
