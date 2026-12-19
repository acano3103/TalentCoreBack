import { Injectable, ConflictException, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { DjangoPasswordHasher } from 'src/common/utils/django-password.util';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { AuthUserRow } from './interfaces/auth-user.interface';
import { UsersQueries } from './queries/users.queries';
import { randomUUID } from 'crypto';
import { ActiveUserDto } from '../auth/dto/active-user.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { NotificationDispatcher } from '../notifications/notification.dispatcher';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationDispatcher,
  ) { }

  private readonly logger = new Logger(UsersService.name);

  async getUserBasicInfo(userID: number) {
    return await this.prisma.auth_user.findUnique({
      where: { id: userID, is_active: true },
      select: { id: true, uuid: true, idTenant: true, username: true, first_name: true, last_name: true, email: true, phone: true, is_superuser: true, is_active: true },
    });
  }

  async getUserFullInfo(userId: number) {
    const [username, roles, enterprises, modules, sites] = await Promise.all([
      UsersQueries.getUsername(this.prisma, userId),
      UsersQueries.getRoles(this.prisma, userId),
      UsersQueries.getEnterprises(this.prisma, userId),
      UsersQueries.getModules(this.prisma, userId),
      UsersQueries.getSites(this.prisma, userId),
    ]);

    return {
      id: userId,
      username: username?.[0]?.username ?? null,
      roles: roles.map(r => r.descripcion),
      enterprises: enterprises.map(e => ({
        id: e.idEmpresa,
        name: e.nombre_comercial,
      })),
      modules: modules.map(m => m.Descripcion),
      sites: sites.map(s => ({
        id: s.idSite,
        name: s.Descripcion,
      })),
    };
  }

  /** GET all users — password never returned, includes role via relUsuarioRol JOIN */
  async findAll(user: ActiveUserDto, page: number, limit: number, search?: string) {
    const offset = (page - 1) * limit;

    const [data, total] = await Promise.all([
      UsersQueries.findAllPaginated(this.prisma, user.idTenant, limit, offset, search),
      UsersQueries.countAll(this.prisma, user.idTenant, search),
    ]);

    return {
      data,
      total,
      currentPage: page,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /** GET single user by id — password never returned, includes role via relUsuarioRol JOIN */
  async findOne(id: number): Promise<any | null> {
    // Obtener los datos base del usuario y su rol
    const userRows = await this.prisma.$queryRaw<any[]>`
      SELECT 
        u.id, u.uuid, u.username, u.first_name, u.last_name, 
        u.email, u.phone, u.is_superuser, u.is_staff, u.is_active,
        u.last_login, u.date_joined,
        r.idRol, c.descripcion AS rol_descripcion
      FROM auth_user u
      LEFT JOIN RelUsuarioRol r ON r.idUsuario = u.id AND r.activo = 1
      LEFT JOIN CatRoles c ON c.idRol = r.idRol AND c.activo = 1
      WHERE u.id = ${id}
      LIMIT 1
    `;

    const userBase = userRows[0];
    if (!userBase) return null;

    // Obtener todas las empresas asignadas activas de este usuario
    const empresasAsignadas = await this.prisma.relUsuarioEmpresa.findMany({
      where: { idUsuario: id, activo: true },
      select: { idEmpresa: true }
    });

    // Obtener todos los sites (ubicaciones) asignados activos de este usuario
    const sitesAsignados = await this.prisma.relUsuarioSite.findMany({
      where: { idUsuario: id, activo: true },
      select: { idSite: true }
    });

    const validSiteIds = sitesAsignados
      .map(s => s.idSite)
      .filter((idSite): idSite is number => idSite !== null && idSite !== undefined);

    // Traemos los detalles de los sites para saber a qué empresa pertenecen y agruparlos de forma correcta
    const sitesDetalle = await this.prisma.catSites.findMany({
      where: {
        idSite: { in: validSiteIds },
        Activo: true
      },
      select: { idSite: true, idEmpresa: true }
    });

    // Construir la estructura jerárquica de 'accessStructure' para el Front
    const accessStructure: Record<number, number[]> = {};

    // Inicializamos las empresas asignadas en el objeto de estructura de forma segura
    empresasAsignadas.forEach(emp => {
      if (emp.idEmpresa !== null && emp.idEmpresa !== undefined) {
        accessStructure[emp.idEmpresa] = [];
      }
    });

    sitesDetalle.forEach(site => {
      if (site.idEmpresa !== null && site.idEmpresa !== undefined && site.idSite !== null && site.idSite !== undefined) {
        if (accessStructure[site.idEmpresa]) {
          accessStructure[site.idEmpresa].push(site.idSite);
        }
      }
    });

    const empleadoVinculado = await this.prisma.empleados.findFirst({
      where: { idUsuario: userBase.uuid },
      select: { idEmpleado: true, nombre: true, primerApellido: true, segundoApellido: true }
    });

    // Retornar el objeto consolidado final
    return {
      ...userBase,
      idEmpleado: empleadoVinculado ? empleadoVinculado.idEmpleado : null,
      empleadoData: empleadoVinculado ? `${empleadoVinculado.nombre} ${empleadoVinculado.primerApellido}` : null,
      accessStructure
    };
  }

  /** POST — create user + assign role atomically via $transaction */
  async create(user: ActiveUserDto, dto: CreateUserDto): Promise<AuthUserRow> {
    // Validar que el nombre de usuario no exista previamente
    const existing = await this.prisma.auth_user.findUnique({
      where: { username: dto.username },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`El nombre de usuario "${dto.username}" ya está en uso.`);
    }

    // Hashear el password con formato Django (PBKDF2-SHA256)
    const hashedPassword = DjangoPasswordHasher.hash(dto.password);
    if (dto.phone !== undefined) dto.phone = dto.phone.replace(/\D/g, '');

    // Ejecutar transacciones atómicas distribuidas en base a la nueva estructura relacional
    const newUserId = await this.prisma.$transaction(async (tx) => {

      // Crear el registro maestro en auth_user
      const newUser = await tx.auth_user.create({
        data: {
          uuid: randomUUID(),
          idTenant: user.idTenant,
          password: hashedPassword,
          last_login: null,
          is_superuser: dto.is_superuser === 1,
          username: dto.username,
          first_name: dto.first_name,
          last_name: dto.last_name,
          email: dto.email,
          phone: dto.phone,
          is_staff: dto.is_staff === 1,
          is_active: dto.is_active === 1,
          date_joined: new Date(),
        },
        select: { id: true, uuid: true },
      });

      // Crear la relación del usuario con su Rol asignado
      await tx.relUsuarioRol.create({
        data: {
          idUsuario: newUser.id,
          idRol: dto.idRol,
          activo: true,
        },
      });

      // Desestructurar la jerarquía de 'accesos' enviada desde el frontend
      const empresaIds: number[] = [];
      const siteIds: number[] = [];

      dto.accesos.forEach((acceso) => {
        empresaIds.push(acceso.idEmpresa);
        if (acceso.ubicaciones && acceso.ubicaciones.length > 0) {
          siteIds.push(...acceso.ubicaciones);
        }
      });

      // Guardar relaciones con las Empresas (relUsuarioEmpresa)
      if (empresaIds.length > 0) {
        const uniqueEmpresas = [...new Set(empresaIds)];
        await tx.relUsuarioEmpresa.createMany({
          data: uniqueEmpresas.map((idEmpresa) => ({
            idUsuario: newUser.id,
            idEmpresa,
            activo: true,
          })),
          skipDuplicates: true,
        });
      }

      // Guardar relaciones con los Sites (relUsuarioSite)
      if (siteIds.length > 0) {
        const uniqueSites = [...new Set(siteIds)];
        await tx.relUsuarioSite.createMany({
          data: uniqueSites.map((idSite) => ({
            idUsuario: newUser.id,
            idSite,
            activo: true,
          })),
          skipDuplicates: true,
        });
      }

      // Si se seleccionó un empleado, actualizar de forma inversa la tabla de empleados
      if (dto.idEmpleado) {
        // Validamos primero que el empleado realmente exista en el sistema
        const empleadoExistente = await tx.empleados.findUnique({
          where: { idEmpleado: dto.idEmpleado },
          select: { idEmpleado: true },
        });

        if (!empleadoExistente) {
          throw new NotFoundException(`El empleado con ID ${dto.idEmpleado} no fue encontrado en el catálogo.`);
        }

        // Se actualiza el campo idUsuario de la tabla empleados mapeando el UUID (String) generado
        await tx.empleados.update({
          where: { idEmpleado: dto.idEmpleado },
          data: {
            idUsuario: newUser.uuid,
          },
        });
      }

      return newUser.id;
    });

    // Retornar el usuario recién estructurado
    const created = await this.findOne(newUserId);

    // Construir URL de login evitando dobles slashes (ej. http://localhost:3001/talentcore/login)
    const rawFrontUrl = (process.env.FRONT_URL || '').replace(/\/+$/, '');
    const loginUrl = rawFrontUrl ? `${rawFrontUrl}/login` : undefined;

    // Envío de Notificaciones asíncronas externas a la DB
    try {
      await this.notifications.notify({
        userUuid: created?.uuid ?? undefined,
        notificationTypeCode: 'USER_CREATED',
        to: dto.email,
        phone: dto.phone,
        subject: 'Bienvenido a TalentCore — Tus credenciales de acceso',
        context: {
          nombre: `${dto.first_name} ${dto.last_name}`.trim(),
          usuario: dto.username,
          password: dto.password, // texto plano antes de hashear (el que entra en auth_user ya va hasheado)
          loginUrl,
        },
      });
    } catch (error) {
      this.logger.error(
        `Usuario ${dto.username} creado (ID ${newUserId}), pero falló el envío de credenciales: ${error instanceof Error ? error.message : error
        }`,
      );
    }

    return created!;
  }

  /** PUT — update user fields and/or role atomically */
  async update(id: number, dto: UpdateUserDto): Promise<any> {
    // Verificar la existencia del usuario y recuperar su UUID
    const existing = await this.prisma.auth_user.findUnique({
      where: { id },
      select: { id: true, uuid: true, username: true },
    });
    if (!existing) {
      throw new NotFoundException(`Usuario con id ${id} no encontrado.`);
    }

    // Validar disponibilidad del username si viene en el DTO y cambió
    if (dto.username !== undefined && dto.username !== existing.username) {
      const usernameOcupado = await this.prisma.auth_user.findFirst({
        where: {
          username: dto.username,
          id: { not: id },
        },
        select: { id: true },
      });

      if (usernameOcupado) {
        throw new ConflictException(`El nombre de usuario "${dto.username}" ya está asignado a otra cuenta.`);
      }
    }

    const userData: Record<string, any> = {};
    if (dto.username !== undefined) userData.username = dto.username;
    if (dto.first_name !== undefined) userData.first_name = dto.first_name;
    if (dto.last_name !== undefined) userData.last_name = dto.last_name;
    if (dto.email !== undefined) userData.email = dto.email;
    if (dto.phone !== undefined) userData.phone = dto.phone.replace(/\D/g, '');
    if (dto.is_active !== undefined) userData.is_active = dto.is_active;

    if (dto.password) {
      userData.password = DjangoPasswordHasher.hash(dto.password);
    }

    // Transacción Atómica total
    await this.prisma.$transaction(async (tx) => {
      // Actualizar datos maestros en auth_user
      if (Object.keys(userData).length > 0) {
        await tx.auth_user.update({ where: { id }, data: userData });
      }

      // Actualizar Rol si cambió
      if (dto.idRol !== undefined) {
        await tx.relUsuarioRol.deleteMany({
          where: { idUsuario: id },
        });
        await tx.relUsuarioRol.create({
          data: { idUsuario: id, idRol: dto.idRol, activo: true },
        });
      }

      // Actualizar Accesos Estructurados (Empresas y Sites)
      if (dto.accesos !== undefined) {
        const newEmpresaIds: number[] = [];
        const newSiteIds: number[] = [];

        dto.accesos.forEach((ac) => {
          newEmpresaIds.push(ac.idEmpresa);
          if (ac.ubicaciones && ac.ubicaciones.length > 0) {
            newSiteIds.push(...ac.ubicaciones);
          }
        });

        // Removemos las empresas anteriores para este usuario
        await tx.relUsuarioEmpresa.deleteMany({ where: { idUsuario: id } });
        if (newEmpresaIds.length > 0) {
          const uniqueEmpresas = [...new Set(newEmpresaIds)];
          await tx.relUsuarioEmpresa.createMany({
            data: uniqueEmpresas.map((idEmpresa) => ({
              idUsuario: id,
              idEmpresa,
              activo: true,
            })),
          });
        }

        // Removemos las sedes anteriores para este usuario
        await tx.relUsuarioSite.deleteMany({ where: { idUsuario: id } });
        if (newSiteIds.length > 0) {
          const uniqueSites = [...new Set(newSiteIds)];
          await tx.relUsuarioSite.createMany({
            data: uniqueSites.map((idSite) => ({
              idUsuario: id,
              idSite,
              activo: true,
            })),
          });
        }
      }

      // Sincronizar Vinculación de Empleados de forma inversa (idUsuario almacena el UUID String)
      if (dto.idEmpleado !== undefined) {
        await tx.empleados.updateMany({
          where: { idUsuario: existing.uuid },
          data: { idUsuario: null },
        });

        if (dto.idEmpleado !== null) {
          const empleadoExistente = await tx.empleados.findUnique({
            where: { idEmpleado: dto.idEmpleado },
            select: { idEmpleado: true },
          });

          if (!empleadoExistente) {
            throw new NotFoundException(`El empleado con ID ${dto.idEmpleado} no existe.`);
          }

          await tx.empleados.update({
            where: { idEmpleado: dto.idEmpleado },
            data: { idUsuario: existing.uuid },
          });
        }
      }
    }, {
      timeout: 15000
    });

    const updated = await this.findOne(id);
    return updated!;
  }

  async changeStatus(id: string, active: boolean) {
    const idUser = Number(id);
    await this.prisma.auth_user.update({
      where: { id: idUser },
      data: {
        is_active: active,
      },
    });

    return {
      message: active ? 'Usuario activado correctamente' : 'Usuario desactivado correctamente'
    };
  }

  async changePassword(activeUser: ActiveUserDto, dto: ChangePasswordDto) {
    // Obtener el usuario actual
    const user = await this.prisma.auth_user.findUnique({
      where: { id: activeUser.id },
      select: { id: true, password: true, username: true, is_active: true },
    });

    if (!user) {
      throw new NotFoundException('El usuario no existe en el sistema.');
    }

    if (!user.is_active) {
      throw new BadRequestException('Tu cuenta de usuario se encuentra inactiva.');
    }

    // Si se proporciona la contraseña actual, validarla
    if (dto.currentPassword) {
      const isCurrentValid = DjangoPasswordHasher.verify(
        dto.currentPassword,
        user.password,
      );

      if (!isCurrentValid) {
        throw new BadRequestException('La contraseña actual es incorrecta.');
      }
    }

    // 3. Evitar que la nueva contraseña sea idéntica a la actual
    const isSamePassword = DjangoPasswordHasher.verify(
      dto.newPassword,
      user.password,
    );
    if (isSamePassword) {
      throw new BadRequestException(
        'La nueva contraseña no puede ser igual a la contraseña actual.',
      );
    }

    // Hashear la nueva contraseña con el formato Django PBKDF2-SHA256
    const hashedPassword = DjangoPasswordHasher.hash(dto.newPassword);

    // Actualizar en la base de datos
    await this.prisma.auth_user.update({
      where: { id: activeUser.id },
      data: {
        password: hashedPassword,
      },
    });

    return {
      success: true,
      message: 'Contraseña actualizada correctamente.',
    };
  }

  async findByRole(activeUser: ActiveUserDto, idRole: number) {
    const idTenant = activeUser.idTenant;

    // 1. Obtener los IDs de usuario asociados al rol y activos
    const relaciones = await this.prisma.relUsuarioRol.findMany({
      where: {
        idRol: idRole,
        activo: true,
      },
      select: {
        idUsuario: true,
      },
    });

    const userIds = relaciones.map((r) => r.idUsuario);

    if (userIds.length === 0) {
      return [];
    }

    // 2. Obtener los usuarios filtrando por tenant e IDs
    const usuarios = await this.prisma.auth_user.findMany({
      where: {
        idTenant: idTenant,
        id: {
          in: userIds,
        },
        is_active: true,
      },
      select: {
        id: true,
        uuid: true,
        username: true,
        first_name: true,
        last_name: true,
        email: true,
      },
    });

    if (usuarios.length === 0) {
      return [];
    }

    const userUuids = usuarios.map((u) => u.uuid);

    // 3. Obtener los empleados activos ligados a esos UUIDs (incluyendo su puesto)
    const empleados = await this.prisma.empleados.findMany({
      where: {
        idTenant: idTenant,
        idUsuario: {
          in: userUuids,
        },
        activo: true,
      },
      select: {
        idEmpleado: true,
        numeroEmpleado: true,
        idUsuario: true,
        idPuesto: true,
        CatPuestos: {
          select: {
            idPuesto: true,
            NombrePuesto: true,
          },
        },
      },
    });

    // Mapeamos los empleados por su idUsuario (uuid) para un lookup O(1)
    const empleadoByUuid = new Map(
      empleados.map((emp) => [emp.idUsuario, emp])
    );

    // 4. Retornar los usuarios con la información del empleado y puesto asignado
    return usuarios.map((usuario) => {
      const empleado = empleadoByUuid.get(usuario.uuid) || null;

      return {
        ...usuario,
        empleado: empleado
          ? {
            idEmpleado: empleado.idEmpleado,
            numeroEmpleado: empleado.numeroEmpleado,
            idPuesto: empleado.idPuesto,
            puesto: empleado.CatPuestos?.NombrePuesto || null,
          }
          : null,
      };
    });
  }

  async findByArea(activeUser: ActiveUserDto, idArea: number) {
    const idTenant = activeUser.idTenant;

    // 1. Obtener todos los puestos activos que pertenecen al área especificada y al tenant
    const puestos = await this.prisma.catPuestos.findMany({
      where: {
        idTenant: idTenant,
        idArea: idArea,
        Activo: true,
      },
      select: {
        idPuesto: true,
        NombrePuesto: true,
      },
    });

    const puestosIds = puestos.map((p) => p.idPuesto);

    if (puestosIds.length === 0) {
      return [];
    }

    // 2. Obtener los empleados activos asignados a esos puestos en el tenant
    const empleados = await this.prisma.empleados.findMany({
      where: {
        idTenant: idTenant,
        idPuesto: {
          in: puestosIds,
        },
        activo: true,
        idUsuario: {
          not: null,
        },
      },
      select: {
        idEmpleado: true,
        numeroEmpleado: true,
        idUsuario: true,
        idPuesto: true,
      },
    });

    const userUuids = empleados
      .map((e) => e.idUsuario)
      .filter((uuid): uuid is string => Boolean(uuid));

    if (userUuids.length === 0) {
      return [];
    }

    // 3. Obtener los usuarios activos a partir de los UUIDs
    const usuarios = await this.prisma.auth_user.findMany({
      where: {
        idTenant: idTenant,
        uuid: {
          in: userUuids,
        },
        is_active: true,
      },
      select: {
        id: true,
        uuid: true,
        username: true,
        first_name: true,
        last_name: true,
        email: true,
      },
    });

    if (usuarios.length === 0) {
      return [];
    }

    const userIds = usuarios.map((u) => u.id);

    // 4. (Opcional según tu ApiOperation) Obtener roles activos de estos usuarios
    const relacionesRol = await this.prisma.relUsuarioRol.findMany({
      where: {
        idUsuario: {
          in: userIds,
        },
        activo: true,
      },
      select: {
        idUsuario: true,
        idRol: true,
      },
    });

    // 5. Indexar en Maps para combinación O(1)
    const puestoById = new Map<number, string>(
      puestos.map((p) => [p.idPuesto, (p.NombrePuesto ?? (p as any).NombrePuesto) || ""])
    );

    const empleadoByUuid = new Map(
      empleados.map((emp) => [emp.idUsuario, emp])
    );

    const rolesByUserId = new Map<number, number[]>();
    for (const rel of relacionesRol) {
      const list = rolesByUserId.get(rel.idUsuario) || [];
      list.push(rel.idRol);
      rolesByUserId.set(rel.idUsuario, list);
    }

    // 6. Ensamblar el payload final
    return usuarios.map((usuario) => {
      const empleado = empleadoByUuid.get(usuario.uuid) || null;
      const nombrePuesto = empleado?.idPuesto ? puestoById.get(empleado.idPuesto) || null : null;
      const roles = rolesByUserId.get(usuario.id) || [];

      return {
        ...usuario,
        roles,
        empleado: empleado
          ? {
            idEmpleado: empleado.idEmpleado,
            numeroEmpleado: empleado.numeroEmpleado,
            idPuesto: empleado.idPuesto,
            puesto: nombrePuesto,
          }
          : null,
      };
    });
  }
}
