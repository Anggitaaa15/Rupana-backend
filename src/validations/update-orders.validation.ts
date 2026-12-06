
import { z } from "zod";

export const updateOrderSchema = z.object({
    status: z.enum(["WAITING_PAYMENT", "REJECTED"], {
        message: "Status pesanan tidak valid",
    }),

    agreedPrice: z.coerce.number()
        .int()
        .positive("Harga harus lebih dari 0")
        .optional(),

    estimatedDays: z.coerce.number()
        .int()
        .positive("Estimasi pengerjaan minimal 1 hari")
        .optional(),

    adminNotes: z.string().trim().optional(),
}).superRefine((data, ctx) => {
    if (data.status === "WAITING_PAYMENT") {
        if (data.estimatedDays === undefined) {
            ctx.addIssue({
                code: "custom",
                path: ["estimatedDays"],
                message: "Estimasi pengerjaan wajib diisi",
            });
        }
    }

    if (data.status === "REJECTED") {
        if (!data.adminNotes) {
            ctx.addIssue({
                code: "custom",
                path: ["adminNotes"],
                message: "Alasan penolakan wajib diisi",
            });
        }
    }
});
