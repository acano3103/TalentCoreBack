import { Prisma } from 'generated/prisma/client';
import { executeMademaPrenominaQuery } from './madema/prenomina.query';

export interface CustomReportQueryDefinition {
    reportKey: string;
    sheetName: string;
    filename: string;
    allowedCompanyIds: number[];
    runQuery: (
        prisma: { $queryRaw: <T = any>(query: Prisma.Sql) => Promise<T> },
        params: { companyId: number; dateFrom: string; dateTo: string },
    ) => Promise<Record<string, any>[]>;
}

export const CUSTOM_REPORTS_REGISTRY = new Map<string, CustomReportQueryDefinition>([
    [
        'madema-prenomina',
        {
            reportKey: 'madema-prenomina',
            sheetName: 'Prenómina Madema',
            filename: 'Reporte_Prenomina_Madema',
            allowedCompanyIds: [3, 4],
            runQuery: (prisma, { dateFrom, dateTo }) =>
                executeMademaPrenominaQuery(prisma, { dateFrom, dateTo }),
        },
    ],
]);