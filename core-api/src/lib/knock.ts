import { Knock } from '@knocklabs/node';

if (!process.env.KNOCK_SECRET_KEY) {
    console.warn(
        'KNOCK_SECRET_KEY is not set. Knock notifications will not work.',
    );
}

export const knock = new Knock({ apiKey: process.env.KNOCK_SECRET_KEY });

export const triggerNotification = async (
    key: string,
    actor: { id: string; name: string },
    recipients: string[],
    data: Record<string, any>,
) => {
    if (!process.env.KNOCK_SECRET_KEY) return;

    try {
        await knock.workflows.trigger(key, {
            actor: actor.id,
            recipients,
            data: {
                ...data,
                actorName: actor.name,
            },
        });
    }
    catch (error) {
        console.error('Error triggering Knock notification:', error);
    }
};
