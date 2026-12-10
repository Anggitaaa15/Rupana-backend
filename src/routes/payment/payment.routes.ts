import { Router } from 'express';
import { PaymentController } from '../../controller/payment/payment.controller';
import { authenticate } from '../../middleware/auth.middleware';
import { authorize } from '../../middleware/role.middleware';

const router = Router();

// Menerima notifikasi pembayaran dari Midtrans
router.post("/notification", PaymentController.handleWebhook);

// Sinkronisasi status pembayaran oleh CUSTOMER dan ADMIN
router.post("/:orderId/sync", authenticate, authorize("CUSTOMER", "ADMIN"), PaymentController.syncPaymentStatus);

router.post("/:orderId", authenticate, authorize("CUSTOMER"), PaymentController.createPayment);

router.get("/:orderId", authenticate, authorize("CUSTOMER", "ADMIN"), PaymentController.getPaymentsByOrder);

export default router;