import { Router } from 'express';
import booksRouter from './books';
import chatRouter from './chat';

const router = Router();

router.use(booksRouter);
router.use(chatRouter);

router.use((_req, res) => {
	res.status(404).json({ error: 'Not found' });
});

export default router;
