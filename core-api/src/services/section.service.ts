import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateSectionParams {
    name: string;
    projectId: string;
    createdById: string;
}

export interface UpdateSectionParams {
    name?: string;
    order?: number;
    color?: string | null;
}

export class SectionService {
    /**
     * Get all sections for a project ordered by order ASC
     */
    static async getSectionsByProject(projectId: string) {
        try {
            const sections = await prisma.section.findMany({
                where: { projectId },
                orderBy: { order: 'asc' },
            });
            return sections;
        }
        catch (error) {
            logger.error('Error fetching sections by project', {
                error,
                projectId,
            });
            throw error;
        }
    }

    /**
     * Create a new section at the end of the project's section list
     */
    static async createSection(params: CreateSectionParams) {
        try {
            const maxOrderResult = await prisma.section.aggregate({
                where: { projectId: params.projectId },
                _max: { order: true },
            });
            const nextOrder = (maxOrderResult._max.order ?? -1) + 1;

            const section = await prisma.section.create({
                data: {
                    name: params.name,
                    order: nextOrder,
                    project: { connect: { id: params.projectId } },
                    createdBy: { connect: { id: params.createdById } },
                },
            });

            logger.info('Created new section', {
                sectionId: section.id,
                projectId: params.projectId,
                name: params.name,
            });

            return section;
        }
        catch (error) {
            logger.error('Error creating section', {
                error,
                projectId: params.projectId,
                name: params.name,
            });
            throw error;
        }
    }

    /**
     * Update a section's name or order
     */
    static async updateSection(sectionId: string, params: UpdateSectionParams) {
        try {
            const section = await prisma.section.update({
                where: { id: sectionId },
                data: {
                    ...(params.name !== undefined && { name: params.name }),
                    ...(params.order !== undefined && { order: params.order }),
                    ...(params.color !== undefined && { color: params.color }),
                },
            });

            return section;
        }
        catch (error) {
            logger.error('Error updating section', { error, sectionId });
            throw error;
        }
    }

    /**
     * Delete a section and all tasks within it
     */
    static async deleteSection(sectionId: string) {
        try {
            await prisma.$transaction([
                prisma.task.deleteMany({ where: { sectionId } }),
                prisma.section.delete({ where: { id: sectionId } }),
            ]);
            logger.info('Deleted section and its tasks', { sectionId });
        }
        catch (error) {
            logger.error('Error deleting section', { error, sectionId });
            throw error;
        }
    }

    /**
     * Get a section by ID
     */
    static async getSectionById(sectionId: string) {
        try {
            return await prisma.section.findUnique({
                where: { id: sectionId },
            });
        }
        catch (error) {
            logger.error('Error fetching section', { error, sectionId });
            throw error;
        }
    }
}
