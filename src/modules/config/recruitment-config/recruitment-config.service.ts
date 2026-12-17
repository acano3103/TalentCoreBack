import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import {
    DEFAULT_RECRUITMENT_CONFIG,
    RecruitmentModuleConfig,
} from './interfaces/recruitment-config.interface';
import { UpdateRecruitmentConfigDto } from './dto/update-recruitment-config.dto';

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
        _companyId?: number,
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
            empresas?: Record<string, Partial<RecruitmentModuleConfig>>;
        };

        const baseConfig = payload.requisitions
            ? payload
            : Object.values(payload.empresas ?? {})[0] ?? null;

        return this.mergeConfig(baseConfig);
    }

    async updateConfiguracionReclutamiento(
        idTenant: number,
        _companyId: number,
        dto: UpdateRecruitmentConfigDto,
    ) {
        try {
            const configuracionFinal: RecruitmentModuleConfig = this.mergeConfig(dto);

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
                `Configuración general de reclutamiento actualizada para tenant ${idTenant}`,
            );

            return {
                message: 'Configuración actualizada exitosamente',
                data: configuracionFinal,
                raw: registro.configuracion,
            };
        } catch (error) {
            this.logger.error(
                `Error al guardar configuración de reclutamiento para tenant ${idTenant}`,
                error?.stack || error,
            );
            throw new InternalServerErrorException(
                'Ocurrió un error al intentar guardar la configuración del módulo.',
            );
        }
    }
}
