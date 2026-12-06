import { Response } from "express";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../../config/db";
import { ordersTable, orderDetailsTable, productsTable, categoriesTable, usersTable, paymentsTable } from "../../config/schema";
import { AuthRequest } from "../../middleware/auth.middleware";
import { createOrderSchema } from "../../validations/order.validation";
import { uploadToCloudinary, deleteFromCloudinary,} from "../../service/cloudinary.service";
import { updateOrderSchema } from "../../validations/update-orders.validation";

export class OrdersController {

    // CREATE ORDER
    static async createOrders(req: AuthRequest, res: Response) {
        let uploadedPublicId: string | null = null;

        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Silakan login terlebih dahulu",
                });
            }

            const userId = req.user.userId;

            const validation = createOrderSchema.safeParse(req.body);

            if (!validation.success) {
                return res.status(400).json({
                    success: false,
                    message: "Validasi gagal",
                    errors: validation.error.flatten().fieldErrors,
                });
            }

            const data = validation.data;

            // CUSTOM tanpa productId wajib mengunggah foto referensi.
            // CUSTOM dengan productId berasal dari Catalog.
            if (
                data.orderType === "CUSTOM" &&
                !data.productId &&
                !req.file
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Gambar referensi furniture wajib diunggah",
                });
            }

            let productId: number | null = null;
            let categoryId: number;
            let furnitureName: string;
            let productBasePrice = 0;

            let width: number | null = data.width ?? null;
            let height: number | null = data.height ?? null;
            let length: number | null = data.length ?? null;

            let material: string | null = data.material ?? null;
            let isSizeCustomized = false;

            // CATALOG
            if (data.orderType === "CATALOG") {
                const [product] = await db
                    .select()
                    .from(productsTable)
                    .where(eq(productsTable.id, data.productId!))
                    .limit(1);

                    
                    if (!product) {
                        return res.status(404).json({
                            success: false,
                            message: "Produk tidak ditemukan",
                        });
                    }
                    
                    productBasePrice = product.basePrice;

                if (!product.isAvailable) {
                    return res.status(400).json({
                        success: false,
                        message: "Produk sedang tidak tersedia",
                    });
                }

                productId = product.id;
                categoryId = product.categoryId;
                furnitureName = product.name;

                width = data.width ?? product.width;
                height = data.height ?? product.height;
                length = data.length ?? product.length;

                material = data.material ?? product.defaultMaterial;

                isSizeCustomized =
                    (data.width !== undefined && data.width !== product.width) ||
                    (data.height !== undefined && data.height !== product.height) ||
                    (data.length !== undefined && data.length !== product.length);

            } else {
                // CUSTOM
                // Jika ada productId, berarti CUSTOM berasal dari Catalog.
                if (data.productId) {
                    const [product] = await db
                        .select()
                        .from(productsTable)
                        .where(eq(productsTable.id, data.productId))
                        .limit(1);

                    if (!product) {
                        return res.status(404).json({
                            success: false,
                            message: "Produk tidak ditemukan",
                        });
                    }

                    if (!product.isAvailable) {
                        return res.status(400).json({
                            success: false,
                            message: "Produk sedang tidak tersedia",
                        });
                    }

                    productId = product.id;
                }

                const [category] = await db
                    .select()
                    .from(categoriesTable)
                    .where(eq(categoriesTable.id, data.categoryId!))
                    .limit(1);

                if (!category) {
                    return res.status(404).json({
                        success: false,
                        message: "Kategori furniture tidak ditemukan",
                    });
                }

                furnitureName = data.furnitureName!;
                categoryId = category.id;
            }

            // Upload foto referensi hanya untuk CUSTOM biasa.
            let referenceImageUrl: string | null = null;

            if (
                data.orderType === "CUSTOM" &&
                !data.productId &&
                req.file
            ) {
                const uploaded = await uploadToCloudinary(
                    req.file.buffer,
                    "rupana/order-references"
                );

                referenceImageUrl = uploaded.secure_url;
                uploadedPublicId = uploaded.public_id;
            }

            // Simpan order dan detail dalam satu transaksi
            const result = await db.transaction(async (tx) => {

                const [newOrder] = await tx
                    .insert(ordersTable)
                    .values({
                        userId,
                        orderType: data.orderType,
                        status: "PENDING_REVIEW",
                        deliveryMethod: data.deliveryMethod,
                        shippingAddress:
                            data.shippingAddress?.trim() || null,
                    })
                    .returning();

                const [newDetail] = await tx
                    .insert(orderDetailsTable)
                    .values({
                        orderId: newOrder.id,
                        productId,
                        categoryId,
                        furnitureName,
                        orderType: data.orderType,

                        width,
                        height,
                        length,

                        isSizeCustomized,
                        material,
                        finishing: data.finishing ?? null,
                        color: data.color ?? null,

                        quantity: data.quantity,
                        agreedPrice:
                            data.orderType === "CATALOG"
                                ? productBasePrice
                                : 0,

                        notes: data.notes?.trim() || null,

                        referenceImageUrl,
                        referenceImagePublicId: uploadedPublicId,
                    })
                    .returning();

                return {
                    order: newOrder,
                    detail: newDetail,
                };
            });

            return res.status(201).json({
                success: true,
                message: "Pesanan berhasil dibuat dan menunggu pemeriksaan admin",
                data: result,
            });

        } catch (error) {

            if (uploadedPublicId) {
                try {
                    await deleteFromCloudinary(uploadedPublicId);
                } catch (deleteError) {
                    console.error(
                        "Gagal menghapus gambar Cloudinary:",
                        deleteError
                    );
                }
            }

            console.error("Create order error:", error);

            return res.status(500).json({
                success: false,
                message: "Terjadi kesalahan saat membuat pesanan",
            });
        }
    }

    // GET ALL ORDER
    static async getAllOrders(req: AuthRequest, res: Response) {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Silakan login terlebih dahulu",
                });
            }

            const { userId, role } = req.user;

            let orders;

            if (role === "CUSTOMER") {
                orders = await db
                    .select({
                        id: ordersTable.id,
                        userId: ordersTable.userId,
                        customerName: usersTable.username,
                        customerProfileImage: usersTable.profileImage,
                        orderType: ordersTable.orderType,
                        status: ordersTable.status,
                        deliveryMethod: ordersTable.deliveryMethod,
                        shippingAddress: ordersTable.shippingAddress,
                        totalPrice: ordersTable.totalPrice,
                        estimatedDays: ordersTable.estimatedDays,
                        createdAt: ordersTable.createdAt,
                        updatedAt: ordersTable.updatedAt,
                        categoryName: categoriesTable.name,
                        furnitureName: orderDetailsTable.furnitureName,
                        quantity: orderDetailsTable.quantity,
                        productImageUrl: productsTable.imageUrl,
                        referenceImageUrl: orderDetailsTable.referenceImageUrl,
                    })
                    .from(ordersTable)
                    .leftJoin(
                        orderDetailsTable,
                        eq(ordersTable.id, orderDetailsTable.orderId)
                    )
                    .leftJoin(
                        usersTable,
                        eq(ordersTable.userId, usersTable.id)
                    )
                    .leftJoin(
                        categoriesTable,
                        eq(orderDetailsTable.categoryId, categoriesTable.id)
                    )
                    .leftJoin(
                        productsTable,
                        eq(orderDetailsTable.productId, productsTable.id)
                    )
                    .where(eq(ordersTable.userId, userId))
                    .orderBy(desc(ordersTable.createdAt));

            } else if (role === "ADMIN" || role === "CRAFTSMAN") {
                const query = db
                    .select({
                        id: ordersTable.id,
                        userId: ordersTable.userId,
                        customerName: usersTable.username,
                        customerProfileImage: usersTable.profileImage,
                        orderType: ordersTable.orderType,
                        status: ordersTable.status,
                        deliveryMethod: ordersTable.deliveryMethod,
                        shippingAddress: ordersTable.shippingAddress,
                        totalPrice: ordersTable.totalPrice,
                        estimatedDays: ordersTable.estimatedDays,
                        createdAt: ordersTable.createdAt,
                        updatedAt: ordersTable.updatedAt,
                        categoryName: categoriesTable.name,
                        furnitureName: orderDetailsTable.furnitureName,
                        quantity: orderDetailsTable.quantity,
                        productImageUrl: productsTable.imageUrl,
                        referenceImageUrl: orderDetailsTable.referenceImageUrl,
                    })
                    .from(ordersTable)
                    .leftJoin(
                        orderDetailsTable,
                        eq(ordersTable.id, orderDetailsTable.orderId)
                    )
                    .leftJoin(
                        usersTable,
                        eq(ordersTable.userId, usersTable.id)
                    )
                    .leftJoin(
                        categoriesTable,
                        eq(orderDetailsTable.categoryId, categoriesTable.id)
                    )
                    .leftJoin(
                        productsTable,
                        eq(orderDetailsTable.productId, productsTable.id)
                    );

                if (role === "CRAFTSMAN") {
                    orders = await query
                        .where(
                            inArray(ordersTable.status, [
                                "DP_PAID",
                                "PAID",
                                "IN_PRODUCTION",
                            ])
                        )
                        .orderBy(desc(ordersTable.createdAt));
                } else {
                    orders = await query.orderBy(
                        desc(ordersTable.createdAt)
                    );
                }

            } else {
                return res.status(403).json({
                    success: false,
                    message: "Anda tidak memiliki akses",
                });
            }

            return res.status(200).json({
                success: true,
                message: "Berhasil mengambil daftar pesanan",
                data: orders,
            });

        } catch (error) {
            console.error("Get All Order error:", error);

            return res.status(500).json({
                success: false,
                message: "Terjadi kesalahan saat mengambil daftar pesanan",
            });
        }
    }

    // GET ORDER BY ID
    static async getOrdersById(req: AuthRequest, res: Response) {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Silakan login terlebih dahulu",
                });
            }

            const id = Number(req.params.id);

            if (!Number.isInteger(id) || id <= 0) {
                return res.status(400).json({
                    success: false,
                    message: "ID pesanan tidak valid",
                });
            }

            const { userId, role } = req.user;

            // Mengambil data pesanan
            const [orders] = await db
                .select()
                .from(ordersTable)
                .where(eq(ordersTable.id, id))
                .limit(1);

            if (!orders) {
                return res.status(404).json({
                    success: false,
                    message: "Pesanan tidak ditemukan",
                });
            }

            // Memeriksa hak akses CUSTOMER
            if (role === "CUSTOMER" && orders.userId !== userId) {
                return res.status(403).json({
                    success: false,
                    message: "Kamu tidak memiliki akses ke pesanan ini",
                });
            }

            // Memeriksa hak akses CRAFTSMAN
            if (
                role === "CRAFTSMAN" &&
                !["DP_PAID", "PAID", "IN_PRODUCTION"].includes(orders.status)
            ) {
                return res.status(403).json({
                    success: false,
                    message: "Pesanan ini belum atau tidak sedang dalam produksi",
                });
            }

            if (
                role !== "CUSTOMER" &&
                role !== "ADMIN" &&
                role !== "CRAFTSMAN"
            ) {
                return res.status(403).json({
                    success: false,
                    message: "Kamu tidak memiliki akses untuk melihat pesanan",
                });
            }

            // Mengambil informasi customer
            const [customer] = await db
                .select({
                    username: usersTable.username,
                    phone: usersTable.phone,
                    address: usersTable.address,
                    profileImage: usersTable.profileImage,
                })
                .from(usersTable)
                .where(eq(usersTable.id, orders.userId))
                .limit(1);

            // Mengambil detail pesanan beserta foto produk
            const details = await db
                .select({
                    detail: orderDetailsTable,
                    productImageUrl: productsTable.imageUrl,
                })
                .from(orderDetailsTable)
                .leftJoin(
                    productsTable,
                    eq(orderDetailsTable.productId, productsTable.id)
                )
                .where(eq(orderDetailsTable.orderId, id));

            const detailsWithImage = details.map((item) => ({
                ...item.detail,
                productImageUrl: item.productImageUrl,
            }));

            // Mengambil data pembayaran
            const payments = await db
                .select()
                .from(paymentsTable)
                .where(eq(paymentsTable.orderId, id));

            return res.status(200).json({
                success: true,
                message: "Berhasil mengambil detail pesanan",
                data: {
                    orders,
                    customer: customer ?? null,
                    details: detailsWithImage,
                    payments,
                },
            });

        } catch (error) {
            console.error("Get order by ID error:", error);

            return res.status(500).json({
                success: false,
                message: "Terjadi kesalahan saat mengambil detail pesanan",
            });
        }
    }

    // CONFIRM ORDER RECEIVED (CUSTOMER)
    static async confirmOrderReceived(req: AuthRequest, res: Response) {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Silakan login terlebih dahulu",
                });
            }

            if (req.user.role !== "CUSTOMER") {
                return res.status(403).json({
                    success: false,
                    message: "Hanya customer yang dapat mengonfirmasi penerimaan pesanan",
                });
            }

            const id = Number(req.params.id);

            if (!Number.isInteger(id) || id <= 0) {
                return res.status(400).json({
                    success: false,
                    message: "ID pesanan tidak valid",
                });
            }

            const [order] = await db
                .select()
                .from(ordersTable)
                .where(eq(ordersTable.id, id))
                .limit(1);

            if (!order) {
                return res.status(404).json({
                    success: false,
                    message: "Pesanan tidak ditemukan",
                });
            }

            if (order.userId !== req.user.userId) {
                return res.status(403).json({
                    success: false,
                    message: "Kamu tidak memiliki akses ke pesanan ini",
                });
            }

            if (order.status !== "READY_TO_SHIP") {
                return res.status(400).json({
                    success: false,
                    message: "Pesanan belum siap untuk dikonfirmasi",
                });
            }

            const [completedOrder] = await db
                .update(ordersTable)
                .set({
                    status: "COMPLETED",
                    updatedAt: new Date(),
                })
                .where(
                    and(
                        eq(ordersTable.id, id),
                        eq(ordersTable.userId, req.user.userId),
                        eq(ordersTable.status, "READY_TO_SHIP")
                    )
                )
                .returning();

            if (!completedOrder) {
                return res.status(409).json({
                    success: false,
                    message: "Status pesanan sudah berubah. Silakan muat ulang",
                });
            }

            return res.status(200).json({
                success: true,
                message: "Pesanan berhasil dikonfirmasi telah diterima",
                data: completedOrder,
            });

        } catch (error) {
            console.error("Confirm order received error:", error);

            return res.status(500).json({
                success: false,
                message: "Terjadi kesalahan saat mengonfirmasi penerimaan pesanan",
            });
        }
    }

    // UPDATE ORDER (ADMIN)
    
    // UPDATE ORDER (ADMIN)
    static async updateOrders(req: AuthRequest, res: Response) {
        try {
            if (!req.user) {
                return res.status(401).json({
                    success: false,
                    message: "Silakan login terlebih dahulu",
                });
            }

            if (req.user.role !== "ADMIN") {
                return res.status(403).json({
                    success: false,
                    message: "Hanya admin yang dapat memperbarui pesanan",
                });
            }

            const id = Number(req.params.id);

            if (!Number.isInteger(id) || id <= 0) {
                return res.status(400).json({
                    success: false,
                    message: "ID pesanan tidak valid",
                });
            }

            const validation = updateOrderSchema.safeParse(req.body);

            if (!validation.success) {
                return res.status(400).json({
                    success: false,
                    message: "Validasi gagal",
                    errors: validation.error.flatten().fieldErrors,
                });
            }

            const data = validation.data;

            const [order] = await db
                .select()
                .from(ordersTable)
                .where(eq(ordersTable.id, id))
                .limit(1);

            if (!order) {
                return res.status(404).json({
                    success: false,
                    message: "Pesanan tidak ditemukan",
                });
            }

            if (order.status !== "PENDING_REVIEW") {
                return res.status(400).json({
                    success: false,
                    message: "Pesanan sudah diperiksa sebelumnya",
                });
            }

            // Menolak pesanan
            if (data.status === "REJECTED") {
                const [rejectedOrder] = await db
                    .update(ordersTable)
                    .set({
                        status: "REJECTED",
                        adminNotes: data.adminNotes!,
                        updatedAt: new Date(),
                    })
                    .where(eq(ordersTable.id, id))
                    .returning();

                return res.status(200).json({
                    success: true,
                    message: "Pesanan berhasil ditolak",
                    data: rejectedOrder,
                });
            }

            // Mengambil detail pesanan
            const details = await db
                .select()
                .from(orderDetailsTable)
                .where(eq(orderDetailsTable.orderId, id));

            if (details.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Detail pesanan tidak ditemukan",
                });
            }

            const detail = details[0];

            // Menentukan harga berdasarkan jenis pesanan
            let agreedPrice: number;

            if (order.orderType === "CATALOG") {
                // Harga Catalog menggunakan harga yang sudah disimpan.
                agreedPrice = detail.agreedPrice;

                if (agreedPrice <= 0) {
                    return res.status(400).json({
                        success: false,
                        message: "Harga produk Catalog tidak tersedia",
                    });
                }
            } else {
                // Harga Custom wajib diisi oleh Admin.
                if (
                    data.agreedPrice === undefined ||
                    data.agreedPrice <= 0
                ) {
                    return res.status(400).json({
                        success: false,
                        message: "Harga wajib diisi untuk pesanan Custom",
                    });
                }

                agreedPrice = data.agreedPrice;
            }

            // Menghitung total harga dan memperbarui pesanan.
            const result = await db.transaction(async (tx) => {
                let updatedDetail = detail;

                // Harga detail hanya diperbarui untuk pesanan Custom.
                if (order.orderType === "CUSTOM") {
                    const [customDetail] = await tx
                        .update(orderDetailsTable)
                        .set({
                            agreedPrice,
                        })
                        .where(eq(orderDetailsTable.id, detail.id))
                        .returning();

                    updatedDetail = customDetail;
                }

                const totalPrice = agreedPrice * detail.quantity;

                const [updatedOrder] = await tx
                    .update(ordersTable)
                    .set({
                        totalPrice,
                        estimatedDays: data.estimatedDays!,
                        adminNotes: data.adminNotes ?? null,
                        status: "WAITING_PAYMENT",
                        updatedAt: new Date(),
                    })
                    .where(eq(ordersTable.id, id))
                    .returning();

                return {
                    order: updatedOrder,
                    detail: updatedDetail,
                };
            });

            return res.status(200).json({
                success: true,
                message: "Pesanan berhasil diperiksa dan menunggu pembayaran",
                data: result,
            });

        } catch (error) {
            console.error("Update order error:", error);

            return res.status(500).json({
                success: false,
                message: "Terjadi kesalahan saat memperbarui pesanan",
            });
        }
    }
}
