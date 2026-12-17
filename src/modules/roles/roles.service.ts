import {
    ConflictException,
    HttpException,
    Injectable,
    Logger,
    NotFoundException,
    UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from 'generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { ActiveUserDto } from '../auth/dto/active-user.dto';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';

// La BD puede estar remota (VPN), asi que la transaccion interactiva lleva un
// timeout explicito por encima del default de 5 s de Prisma.
const OPCIONES_TRANSACCION = {
    maxWait: 15_000,
    timeout: 20_000,
};

@Injectable()
export class RolesService {
    private readonly logger = new Logger(RolesService.name);

    constructor(private readonly prismaService: PrismaService) { }

    private permisosActivosInclude(idTenant: number): Prisma.CatRolesInclude {
        return {
            RelRolPermisos: {
                where: {
                    activo: true,
                    idTenant,
                    CatModulos: {
                        Activo: true,
                        idTenant,
                    },
                },
                include: {
                    CatModulos: true,
                },
            },
        };
    }

    // Los errores internos de Prisma no deben llegar al cliente (exponen rutas
    // locales y detalles de la BD): se registran completos aqui y se responde
    // con un 500 generico en el formato del proyecto. Solo aplica a este modulo;
    // el filtro global del proyecto no se modifica para no afectar a otros modulos.
    private errorInterno(error: unknown, contexto: string, mensaje: string, code: string): HttpException {
        this.logger.error(`${contexto} | ${error instanceof Error ? error.stack : String(error)}`);

        return new HttpException(
            {
                message: mensaje,
                error: 'Internal Server Error',
                code,
            },
            500,
        );
    }

    async findAll(user: ActiveUserDto) {
        try {
            return await this.prismaService.catRoles.findMany({
                where: {
                    activo: true,
                    idTenant: user.idTenant,
                },
                include: this.permisosActivosInclude(user.idTenant),
            });
        } catch (error) {
            if (error instanceof HttpException) {
                throw error;
            }
            throw this.errorInterno(
                error,
                `findAll | tenant=${user.idTenant}`,
                'Ocurrio un error inesperado. Intenta de nuevo.',
                'ERROR_INTERNO',
            );
        }
    }

    async findOne(user: ActiveUserDto, id: number) {
        try {
            const rol = await this.prismaService.catRoles.findUnique({
                where: {
                    idRol: id,
                    idTenant: user.idTenant,
                },
                include: this.permisosActivosInclude(user.idTenant),
            });

            if (!rol) {
                throw new NotFoundException('Rol no encontrado o no pertenece a tu empresa.');
            }

            return rol;
        } catch (error) {
            if (error instanceof HttpException) {
                throw error;
            }
            throw this.errorInterno(
                error,
                `findOne | rol=${id} | tenant=${user.idTenant}`,
                'Ocurrio un error inesperado. Intenta de nuevo.',
                'ERROR_INTERNO',
            );
        }
    }

    async findModulos(user: ActiveUserDto) {
        try {
            return await this.prismaService.catModulos.findMany({
                where: {
                    Activo: true,
                    idTenant: user.idTenant,
                },
                select: {
                    idModulo: true,
                    Descripcion: true,
                    Codigo: true,
                    idPadre: true,
                    Activo: true,
                },
                orderBy: { Descripcion: 'asc' },
            });
        } catch (error) {
            if (error instanceof HttpException) {
                throw error;
            }
            throw this.errorInterno(
                error,
                `findModulos | tenant=${user.idTenant}`,
                'Ocurrio un error inesperado. Intenta de nuevo.',
                'ERROR_INTERNO',
            );
        }
    }

    async create(user: ActiveUserDto, dto: CreateRoleDto) {
        const idTenant = user.idTenant;
        const descripcion = dto.rol.descripcion;
        const permisosPorModulo = new Map(dto.permisos.map((permiso) => [permiso.idModulo, permiso]));

        try {
            const { rolCreado, modulosConAcceso } = await this.prismaService.$transaction(
                async (tx) => {
                    // Nombre repetido en el tenant (incluye roles inactivos), comparando
                    // LOWER(TRIM(descripcion)) en ambos lados. Se hace dentro de la
                    // transaccion para que el 409 no dependa del momento de la lectura.
                    const rolesExistentes = await tx.catRoles.findMany({
                        where: {
                            idTenant,
                        },
                        select: {
                            descripcion: true,
                        },
                    });
                    const nombreNormalizado = descripcion.trim().toLowerCase();
                    const nombreRepetido = rolesExistentes.some(
                        (rol) => rol.descripcion.trim().toLowerCase() === nombreNormalizado,
                    );

                    if (nombreRepetido) {
                        throw new ConflictException({
                            message: 'Ya existe un rol con ese nombre en tu empresa.',
                            error: 'Conflict',
                            code: 'ROL_DUPLICADO',
                        });
                    }

                    const modulosActivos = await tx.catModulos.findMany({
                        where: {
                            Activo: true,
                            idTenant,
                        },
                        select: {
                            idModulo: true,
                        },
                    });
                    const conjuntoActivos = new Set(modulosActivos.map((modulo) => modulo.idModulo));
                    const idModulosRechazados = dto.permisos
                        .map((permiso) => permiso.idModulo)
                        .filter((idModulo) => !conjuntoActivos.has(idModulo));

                    if (idModulosRechazados.length > 0) {
                        throw new UnprocessableEntityException({
                            message: 'Uno o mas modulos no estan disponibles para este rol.',
                            code: 'MODULOS_INVALIDOS',
                            detail: { idModulosRechazados },
                        });
                    }

                    const permisosSinVer = dto.permisos
                        .filter((permiso) => !permiso.ver && (permiso.crear || permiso.editar || permiso.eliminar))
                        .map((permiso) => permiso.idModulo);

                    if (permisosSinVer.length > 0) {
                        throw new UnprocessableEntityException({
                            message: 'Los permisos para crear, editar o eliminar requieren tambien el permiso de ver.',
                            code: 'VER_REQUERIDO',
                            detail: { idModulos: permisosSinVer },
                        });
                    }

                    const rol = await tx.catRoles.create({
                        data: {
                            idTenant,
                            descripcion,
                            activo: true,
                        },
                    });

                    // Una fila por cada modulo activo del tenant: los modulos que no
                    // vienen en el payload quedan con los cuatro permisos en false.
                    const filas = modulosActivos.map((modulo) => {
                        const permiso = permisosPorModulo.get(modulo.idModulo);

                        return {
                            idTenant,
                            idRol: rol.idRol,
                            idModulo: modulo.idModulo,
                            puedeVer: permiso?.ver ?? false,
                            puedeCrear: permiso?.crear ?? false,
                            puedeActualizar: permiso?.editar ?? false,
                            puedeEliminar: permiso?.eliminar ?? false,
                            activo: true,
                        };
                    });

                    await tx.relRolPermisos.createMany({
                        data: filas,
                    });

                    const rolConPermisos = await tx.catRoles.findUnique({
                        where: {
                            idRol: rol.idRol,
                            idTenant,
                        },
                        include: this.permisosActivosInclude(idTenant),
                    });

                    if (!rolConPermisos) {
                        throw new NotFoundException('Rol no encontrado o no pertenece a tu empresa.');
                    }

                    return {
                        rolCreado: rolConPermisos,
                        modulosConAcceso: filas.filter((fila) => fila.puedeVer).length,
                    };
                },
                OPCIONES_TRANSACCION,
            );

            this.logger.log(
                `Rol creado | idRol=${rolCreado.idRol} | tenant=${idTenant} | descripcion=${descripcion} | usuario=${user.id} | modulosConAcceso=${modulosConAcceso} | fecha=${new Date().toISOString()}`,
            );

            return rolCreado;
        } catch (error) {
            if (error instanceof HttpException) {
                throw error;
            }
            throw this.errorInterno(
                error,
                `create | tenant=${idTenant} | usuario=${user.id}`,
                'No se pudo crear el rol. Intenta de nuevo.',
                'ERROR_CREAR_ROL',
            );
        }
    }

    async update(user: ActiveUserDto, id: number, dto: UpdateRoleDto) {
        const idTenant = user.idTenant;
        const idsModulo = dto.permisos.map((permiso) => permiso.idModulo);

        try {
            const { rolActualizado, resumen } = await this.prismaService.$transaction(
                async (tx) => {
                    const rol = await tx.catRoles.findUnique({
                        where: {
                            idRol: id,
                            idTenant,
                        },
                    });

                    if (!rol) {
                        throw new NotFoundException('Rol no encontrado o no pertenece a tu empresa.');
                    }

                    const modulosValidos = await tx.catModulos.findMany({
                        where: {
                            idModulo: { in: idsModulo },
                            Activo: true,
                            idTenant,
                        },
                        select: {
                            idModulo: true,
                            idPadre: true,
                        },
                    });
                    const conjuntoValidos = new Set(modulosValidos.map((modulo) => modulo.idModulo));
                    const idModulosRechazados = idsModulo.filter((idModulo) => !conjuntoValidos.has(idModulo));

                    if (idModulosRechazados.length > 0) {
                        throw new UnprocessableEntityException({
                            message: 'Uno o mas modulos no estan disponibles para este rol.',
                            code: 'MODULOS_INVALIDOS',
                            detail: { idModulosRechazados },
                        });
                    }

                    const permisosSinVer = dto.permisos
                        .filter((permiso) => !permiso.ver && (permiso.crear || permiso.editar || permiso.eliminar))
                        .map((permiso) => permiso.idModulo);

                    if (permisosSinVer.length > 0) {
                        throw new UnprocessableEntityException({
                            message: 'Los permisos para crear, editar o eliminar requieren tambien el permiso de ver.',
                            code: 'VER_REQUERIDO',
                            detail: { idModulos: permisosSinVer },
                        });
                    }

                    // Normaliza la jerarquía: si un módulo hijo tiene `ver: true`,
                    // su módulo padre también debe quedar con `ver: true`.
                    const mapaPadrePorModulo = new Map<number, number | null>(
                        modulosValidos.map((modulo) => [modulo.idModulo, modulo.idPadre]),
                    );
                    const mapaPermisosNormalizados = new Map(
                        dto.permisos.map((permiso) => [permiso.idModulo, { ...permiso }]),
                    );

                    const padresPorActivar = new Set<number>();
                    for (const permiso of dto.permisos) {
                        if (!permiso.ver) continue;
                        const idPadre = mapaPadrePorModulo.get(permiso.idModulo);
                        if (idPadre != null) {
                            padresPorActivar.add(idPadre);
                        }
                    }

                    if (padresPorActivar.size > 0) {
                        const padresValidos = await tx.catModulos.findMany({
                            where: {
                                idModulo: { in: Array.from(padresPorActivar) },
                                Activo: true,
                                idTenant,
                            },
                            select: {
                                idModulo: true,
                            },
                        });

                        for (const padre of padresValidos) {
                            const permisoPadre = mapaPermisosNormalizados.get(padre.idModulo);
                            if (permisoPadre) {
                                permisoPadre.ver = true;
                            } else {
                                mapaPermisosNormalizados.set(padre.idModulo, {
                                    idModulo: padre.idModulo,
                                    ver: true,
                                    crear: false,
                                    editar: false,
                                    eliminar: false,
                                });
                            }
                        }
                    }

                    const permisosFinales = Array.from(mapaPermisosNormalizados.values());
                    const idsModuloFinales = permisosFinales.map((permiso) => permiso.idModulo);

                    // Trae todas las filas del rol (no solo las del payload) en una sola
                    // consulta: sirve para comparar el estado previo, detectar los modulos
                    // removidos y evitar el updateMany cuando no hay nada que desactivar.
                    const existentes = await tx.relRolPermisos.findMany({
                        where: {
                            idRol: id,
                        },
                        select: {
                            idModulo: true,
                            puedeVer: true,
                            puedeCrear: true,
                            puedeActualizar: true,
                            puedeEliminar: true,
                            activo: true,
                        },
                    });
                    const mapaExistente = new Map(existentes.map((registro) => [registro.idModulo, registro]));
                    const conjuntoPayload = new Set(idsModuloFinales);

                    let agregados = 0;
                    let modificados = 0;
                    let reactivados = 0;

                    // Solo se escribe lo que cambio: los modulos identicos al estado
                    // previo no generan consulta.
                    for (const permiso of permisosFinales) {
                        const registroActual = mapaExistente.get(permiso.idModulo);
                        const sinCambios =
                            registroActual !== undefined &&
                            registroActual.activo &&
                            registroActual.puedeVer === permiso.ver &&
                            registroActual.puedeCrear === permiso.crear &&
                            registroActual.puedeActualizar === permiso.editar &&
                            registroActual.puedeEliminar === permiso.eliminar;

                        if (sinCambios) {
                            continue;
                        }

                        if (!registroActual) {
                            agregados += 1;
                        } else if (!registroActual.activo) {
                            reactivados += 1;
                        } else {
                            modificados += 1;
                        }

                        const data = {
                            idTenant,
                            puedeVer: permiso.ver,
                            puedeCrear: permiso.crear,
                            puedeActualizar: permiso.editar,
                            puedeEliminar: permiso.eliminar,
                            activo: true,
                        };

                        await tx.relRolPermisos.upsert({
                            where: { idRol_idModulo: { idRol: id, idModulo: permiso.idModulo } },
                            create: {
                                idRol: id,
                                idModulo: permiso.idModulo,
                                ...data,
                            },
                            update: data,
                        });
                    }

                    // Un solo updateMany para todos los removidos, y solo si existe
                    // al menos un modulo activo ausente del payload.
                    let desactivados = 0;
                    const hayRemovidos = existentes.some(
                        (registro) => registro.activo && !conjuntoPayload.has(registro.idModulo),
                    );

                    if (hayRemovidos) {
                        const permisosDesactivados = await tx.relRolPermisos.updateMany({
                            where: {
                                idRol: id,
                                activo: true,
                                ...(idsModuloFinales.length > 0 ? { idModulo: { notIn: idsModuloFinales } } : {}),
                            },
                            data: {
                                activo: false,
                            },
                        });
                        desactivados = permisosDesactivados.count;
                    }

                    if (dto.rol?.descripcion !== undefined) {
                        await tx.catRoles.update({
                            where: {
                                idRol: id,
                            },
                            data: {
                                descripcion: dto.rol.descripcion,
                            },
                        });
                    }

                    const rolConPermisos = await tx.catRoles.findUnique({
                        where: {
                            idRol: id,
                            idTenant,
                        },
                        include: this.permisosActivosInclude(idTenant),
                    });

                    if (!rolConPermisos) {
                        throw new NotFoundException('Rol no encontrado o no pertenece a tu empresa.');
                    }

                    return {
                        rolActualizado: rolConPermisos,
                        resumen: {
                            agregados,
                            modificados,
                            reactivados,
                            desactivados,
                        },
                    };
                },
                OPCIONES_TRANSACCION,
            );

            this.logger.log(
                `Permisos de rol actualizados | usuario=${user.id} | rol=${id} | tenant=${idTenant} | fecha=${new Date().toISOString()} | resumen=${JSON.stringify(resumen)}`,
            );

            return rolActualizado;
        } catch (error) {
            if (error instanceof HttpException) {
                throw error;
            }
            throw this.errorInterno(
                error,
                `update | rol=${id} | tenant=${idTenant} | usuario=${user.id}`,
                'No se pudieron actualizar los permisos del rol. Intenta de nuevo.',
                'ERROR_ACTUALIZAR_PERMISOS',
            );
        }
    }

}
