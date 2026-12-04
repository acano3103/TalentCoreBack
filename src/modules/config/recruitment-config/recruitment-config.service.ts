import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import {
    DEFAULT_RECRUITMENT_CONFIG,
    RecruitmentModuleConfig,
} from './interfaces/recruitment-config.interface';
import { UpdateRecruitmentConfigDto } from './dto/update-recruitment-config.dto';

type ConfiguracionPorEmpresa = Record<string, Partial<RecruitmentModuleConfig>>;

@Injectable()
export class RecruitmentConfigService {
    private readonly logger = new Logger(RecruitmentConfigService.name);
    private readonly moduloCodigo = 'recruitment';

    constructor(private readonly prisma: PrismaService) { }

    private mergeConfig(raw?: Partial<RecruitmentModuleConfig> | null): RecruitmentModuleConfig {
        return {
            ...DEFAULT_RECRUITMENT_CONFIG,
            ...(raw ?? {}),
            requisitions: {
                ...DEFAULT_RECRUITMENT_CONFIG.requisitions,
                ...(raw?.requisitions ?? {}),
            },
        };
    }

    async getConfiguracionReclutamiento(
        idTenant: number,
        companyId: number,
    ): Promise<RecruitmentModuleConfig> {
        const registro = await this.prisma.tenantConfiguracionesModulos.findUnique({
            where: {
                idTenant_moduloCodigo: {
                    idTenant,
                    moduloCodigo: this.moduloCodigo,
                },
            },
        });

        if (!registro || !registro.configuracion) {
            return this.mergeConfig(null);
        }

        const payload = registro.configuracion as Partial<RecruitmentModuleConfig> & {
            empresas?: ConfiguracionPorEmpresa;
        };

        const configEmpresa = payload.empresas?.[String(companyId)] ?? payload;
        return this.mergeConfig(configEmpresa);
    }

    async updateConfiguracionReclutamiento(
        idTenant: number,
        companyId: number,
        dto: UpdateRecruitmentConfigDto,
    ) {
        try {
            const actual = await this.prisma.tenantConfiguracionesModulos.findUnique({
                where: {
                    idTenant_moduloCodigo: {
                        idTenant,
                        moduloCodigo: this.moduloCodigo,
                    },
                },
            });

            const payloadActual =
                (actual?.configuracion as (Partial<RecruitmentModuleConfig> & {
                    empresas?: ConfiguracionPorEmpresa;
                }) | null) ?? {};

            const nuevaConfigEmpresa: RecruitmentModuleConfig = this.mergeConfig(dto);

            const configuracionFinal = {
                empresas: {
                    ...(payloadActual.empresas ?? {}),
                    [String(companyId)]: nuevaConfigEmpresa,
                },
            };

            const registro = await this.prisma.tenantConfiguracionesModulos.upsert({
                where: {
                    idTenant_moduloCodigo: {
                        idTenant,
                        moduloCodigo: this.moduloCodigo,
                    },
                },
                create: {
                    idTenant,
                    moduloCodigo: this.moduloCodigo,
                    configuracion: configuracionFinal as any,
                    activo: true,
                },
                update: {
                    configuracion: configuracionFinal as any,
                    activo: true,
                },
            });

            this.logger.log(
                `Configuración de reclutamiento actualizada para tenant ${idTenant}, empresa ${companyId}`,
            );

            return {
                message: 'Configuración actualizada exitosamente',
                data: nuevaConfigEmpresa,
                raw: registro.configuracion,
            };
        } catch (error) {
            this.logger.error(
                `Error al guardar configuración de reclutamiento para tenant ${idTenant}, empresa ${companyId}`,
                error?.stack || error,
            );
            throw new InternalServerErrorException(
                'Ocurrió un error al intentar guardar la configuración del módulo.',
            );
        }
    }
}