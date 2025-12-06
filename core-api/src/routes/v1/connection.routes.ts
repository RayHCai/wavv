import { Router } from 'express';

import { ConnectionController } from '@/controllers/connection.controller';
import { requireUserAuth } from '@/middleware';

const router = Router();

// All connection routes require authentication
router.get('/', requireUserAuth, ConnectionController.getConnections);
router.post('/', requireUserAuth, ConnectionController.createConnection);
router.get('/:id', requireUserAuth, ConnectionController.getConnection);
router.patch('/:id', requireUserAuth, ConnectionController.updateConnection);
router.delete('/:id', requireUserAuth, ConnectionController.deleteConnection);

export default router;
