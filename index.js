import express from "express";
import cors from "cors";
import { MongoClient, ObjectId } from "mongodb";
import "dotenv/config";
import { createRemoteJWKSet, jwtVerify } from "jose";

const app = express();
const port = 5000;

app.use(express.json());
app.use(cors());
// vercel server - https://fixmate-server-one.vercel.app/
// vercel client - https://fixmate-client-gilt.vercel.app/



// BetterAuth client URL environment variable থেকে নেওয়া
const CLIENT_URL = process.env.CLIENT_URL;

if (!CLIENT_URL) {
  throw new Error("CLIENT_URL is missing in environment variables");
}

// BetterAuth JWT public key
const JWKS = createRemoteJWKSet(
  new URL("/api/auth/jwks", CLIENT_URL)
);
// =====================================
// 1. DATABASE CONNECTION
// =====================================

const client = new MongoClient(
    `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASSWORD}@cluster0.tcyjszt.mongodb.net/`
);

await client.connect();
console.log("MongoDB Connected Successfully");

const database = client.db("fixmate9");

const usersCollection = database.collection("user");
const servicesCollection = database.collection("services");
const bookingsCollection = database.collection("bookings");

// =====================================
// 2. AUTHENTICATION & ROLE MIDDLEWARE
// =====================================

// STEP 1: JWT Token Verify
const verifyToken = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;

        // Token 
        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).send({
                success: false,
                message: "Token missing",
            });
        }

        // Bearer বাদ দিয়ে Token নেওয়া
        const token = authHeader.split(" ")[1];

        if (!token) {
            return res.status(401).send({
                success: false,
                message: "Token missing",
            });
        }

        // BetterAuth দিয়ে JWT verify
        const { payload } = await jwtVerify(token, JWKS);

        const userId = payload.sub;

        if (!userId) {
            return res.status(401).send({
                success: false,
                message: "Invalid token: User ID missing",
            });
        }

        // MongoDB user খোঁজা
        const userConditions = [];

        if (ObjectId.isValid(userId)) {
            userConditions.push({
                _id: new ObjectId(userId),
            });
        }

        userConditions.push({
            id: userId,
        });

        if (typeof payload.email === "string") {
            userConditions.push({
                email: payload.email,
            });
        }

        const dbUser = await usersCollection.findOne({
            $or: userConditions,
        });

        console.log("MongoDB User Found:", !!dbUser);

        if (!dbUser) {
            return res.status(401).send({
                success: false,
                message: "User not found in database",
            });
        }

        // Database থেকে আসল user তথ্য নেওয়া
        req.user = {
            id: dbUser._id?.toString() || dbUser.id,
            email: dbUser.email,
            name: dbUser.name,
            role: dbUser.role,
        };


        next();

    } catch (error) {
        console.error("JWT Verification Error:", error.message);

        return res.status(401).send({
            success: false,
            message: "Invalid or expired token",
        });
    }
};

// =====================================
// STEP 2: COMMON ROLE CHECK
// =====================================

const checkRole = (requiredRole) => {
    return (req, res, next) => {

        // Login করা আছে কি না
        if (!req.user) {
            return res.status(401).send({
                success: false,
                message: "Unauthorized: Please login first",
            });
        }

        // Role মিলিয়ে দেখা
        if (req.user.role !== requiredRole) {
            return res.status(403).send({
                success: false,
                message: `Forbidden: ${requiredRole} access required`,
            });
        }

        next();
    };
};

// =====================================
// STEP 3: THREE ROLE MIDDLEWARES
// =====================================

const verifyCustomer = checkRole("customer");
const verifyTechnician = checkRole("technician");
const verifyAdmin = checkRole("admin");

// =====================================
// 3. JWT & ROLE TEST ROUTES
// =====================================

app.get("/test-token", verifyToken, (req, res) => {
    res.send({
        success: true,
        message: "JWT Verification Successful",
        user: req.user,
    });
});

app.get("/test-customer", verifyToken, verifyCustomer, (req, res) => {
    res.send({
        success: true,
        message: "Customer middleware working",
        user: req.user,
    });
});

app.get("/test-technician", verifyToken, verifyTechnician, (req, res) => {
    res.send({
        success: true,
        message: "Technician middleware working",
        user: req.user,
    });
});

app.get("/test-admin", verifyToken, verifyAdmin, (req, res) => {
    res.send({
        success: true,
        message: "Admin middleware working",
        user: req.user,
    });
});

// =====================================
// 4. COMMON / PUBLIC APIs
// =====================================

// Home
app.get("/", (req, res) => {
    res.send("FixMate Server Running");
});

// Get All Approved and Available Services
app.get("/services", async (req, res) => {
    try {
        const { category } = req.query;

        const query = {
            approvalStatus: "approved",
            isAvailable: true,
        };

        if (category && category !== "All") {
            query.category = category;
        }

        const result = await servicesCollection.find(query).toArray();

        res.send(result);

    } catch (error) {
        console.error("Get services error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch services",
        });
    }
});

// Get Single Service By ID
app.get("/services/:id", async (req, res) => {
    try {
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid service ID",
            });
        }

        const result = await servicesCollection.findOne({
            _id: new ObjectId(id),
        });

        if (!result) {
            return res.status(404).send({
                success: false,
                message: "Service not found",
            });
        }

        res.send(result);

    } catch (error) {
        console.error("Get single service error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch service",
        });
    }
});


// =====================================
// 5. CUSTOMER APIs
// =====================================

// Customer: Create New Booking
app.post("/bookings", verifyToken, verifyCustomer, async (req, res) => {
    try {
        const data = req.body;

        // Service ID check
        if (!data.serviceId || !ObjectId.isValid(data.serviceId)) {
            return res.status(400).send({
                success: false,
                message: "Valid service ID is required",
            });
        }

        // Approved এবং available service খোঁজা
        const service = await servicesCollection.findOne({
            _id: new ObjectId(data.serviceId),
            approvalStatus: "approved",
            isAvailable: true,
        });

        if (!service) {
            return res.status(404).send({
                success: false,
                message: "Service not available",
            });
        }

        // Technician নিজের service নিজে book করতে পারবে না
        if (service.technicianEmail === req.user.email) {
            return res.status(400).send({
                success: false,
                message: "You cannot book your own service",
            });
        }

        // Duplicate active booking check
        const existingBooking = await bookingsCollection.findOne({
            serviceId: service._id.toString(),
            customerEmail: req.user.email,
            status: {
                $in: ["requested", "accepted", "in-progress"],
            },
        });

        if (existingBooking) {
            return res.status(409).send({
                success: false,
                message: "You already have an active booking for this service",
            });
        }

        // Booking data তৈরি
        const bookingData = {
            serviceId: service._id.toString(),
            serviceTitle: service.title,
            serviceImage: service.image,
            category: service.category,
            basePrice: service.basePrice,

            technicianName: service.technicianName,
            technicianEmail: service.technicianEmail,

            // Customer-এর পরিচয় Token থেকে নেওয়া
            customerName: req.user.name,
            customerEmail: req.user.email,

            customerPhone: data.customerPhone || "",
            address: data.address || "",
            preferredDate: data.preferredDate || "",
            problemDescription: data.problemDescription || "",

            status: "requested",
            finalAmount: service.basePrice,
            paymentStatus: "unpaid",
            createdAt: new Date(),
        };

        const result = await bookingsCollection.insertOne(bookingData);

        res.status(201).send({
            success: true,
            message: "Booking successful",
            insertedId: result.insertedId,
        });

    } catch (error) {
        console.error("Create booking error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to create booking",
        });
    }
});

// Customer: Get My Bookings
app.get("/bookings/customer/:email", verifyToken, verifyCustomer, async (req, res) => {
    try {
        // URL-এর email বিশ্বাস করা হচ্ছে না
        // Token থেকে আসল customer email নেওয়া হচ্ছে
        const result = await bookingsCollection
            .find({
                customerEmail: req.user.email,
            })
            .sort({ createdAt: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get customer bookings error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch bookings",
        });
    }
});

// =====================================
// 6. TECHNICIAN APIs
// =====================================

// Technician: Add New Service
app.post("/add-service", verifyToken, verifyTechnician, async (req, res) => {
    try {
        const data = req.body;

        const serviceData = {
            title: data.title,
            category: data.category,
            description: data.description,
            image: data.image,
            basePrice: Number(data.basePrice),
            estimatedDuration: data.estimatedDuration,
            serviceMode: data.serviceMode,
            serviceArea: data.serviceArea,

            // Technician info Token থেকে নেওয়া
            technicianName: req.user.name,
            technicianEmail: req.user.email,

            approvalStatus: "pending",
            isAvailable: true,
            createdAt: new Date(),
        };

        if (
            !serviceData.title ||
            !serviceData.category ||
            !Number.isFinite(serviceData.basePrice) ||
            serviceData.basePrice < 0
        ) {
            return res.status(400).send({
                success: false,
                message: "Valid service title, category and price are required",
            });
        }

        const result = await servicesCollection.insertOne(serviceData);

        res.status(201).send({
            success: true,
            message: "Service added successfully",
            insertedId: result.insertedId,
        });

    } catch (error) {
        console.error("Add service error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to add service",
        });
    }
});

// Technician: Get My Services
app.get("/services/technician/:email", verifyToken, verifyTechnician, async (req, res) => {
    try {
        // Token-এর email দিয়ে নিজের service বের করা
        const result = await servicesCollection
            .find({
                technicianEmail: req.user.email,
            })
            .sort({ createdAt: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get technician services error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch services",
        });
    }
});

// Technician: Update My Service
app.patch("/services/:id", verifyToken, verifyTechnician, async (req, res) => {
    try {
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid service ID",
            });
        }

        const updatedData = { ...req.body };

        // গুরুত্বপূর্ণ field client পরিবর্তন করতে পারবে না
        delete updatedData._id;
        delete updatedData.technicianEmail;
        delete updatedData.technicianName;
        delete updatedData.approvalStatus;
        delete updatedData.createdAt;

        if (updatedData.basePrice !== undefined) {
            updatedData.basePrice = Number(updatedData.basePrice);

            if (
                !Number.isFinite(updatedData.basePrice) ||
                updatedData.basePrice < 0
            ) {
                return res.status(400).send({
                    success: false,
                    message: "Invalid service price",
                });
            }
        }

        // Service edit হলে আবার Admin approval লাগবে
        updatedData.approvalStatus = "pending";
        updatedData.updatedAt = new Date();

        const result = await servicesCollection.updateOne(
            {
                _id: new ObjectId(id),
                technicianEmail: req.user.email,
            },
            {
                $set: updatedData,
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                success: false,
                message: "Service not found or not yours",
            });
        }

        res.send({
            success: true,
            message: "Service updated successfully",
        });

    } catch (error) {
        console.error("Update service error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to update service",
        });
    }
});

// Technician: Delete My Service
app.delete("/services/:id", verifyToken, verifyTechnician, async (req, res) => {
    try {
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid service ID",
            });
        }

        const result = await servicesCollection.deleteOne({
            _id: new ObjectId(id),
            technicianEmail: req.user.email,
        });

        if (result.deletedCount === 0) {
            return res.status(404).send({
                success: false,
                message: "Service not found or not yours",
            });
        }

        res.send({
            success: true,
            message: "Service deleted successfully",
        });

    } catch (error) {
        console.error("Delete service error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to delete service",
        });
    }
});

// Technician: Get Assigned Booking Requests
app.get("/bookings/technician/:email", verifyToken, verifyTechnician, async (req, res) => {
    try {
        const result = await bookingsCollection
            .find({
                technicianEmail: req.user.email,
            })
            .sort({ createdAt: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get technician bookings error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch bookings",
        });
    }
});

// Technician: Update Booking Status
// Accept / Reject / Start Work / Complete
app.patch("/bookings/:id/status", verifyToken, verifyTechnician, async (req, res) => {
    try {
        const id = req.params.id;
        const { status: nextStatus, finalAmount } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid booking ID",
            });
        }

        // Technician শুধু নিজের assigned booking update করতে পারবে
        const booking = await bookingsCollection.findOne({
            _id: new ObjectId(id),
            technicianEmail: req.user.email,
        });

        if (!booking) {
            return res.status(404).send({
                success: false,
                message: "Booking not found",
            });
        }

        // Allowed status transitions
        const allowedTransitions = {
            requested: ["accepted", "rejected"],
            accepted: ["in-progress"],
            "in-progress": ["completed"],
        };

        const allowedNext = allowedTransitions[booking.status] || [];

        if (!allowedNext.includes(nextStatus)) {
            return res.status(400).send({
                success: false,
                message: `Cannot change status from '${booking.status}' to '${nextStatus}'`,
            });
        }

        const updateDoc = {
            status: nextStatus,
            updatedAt: new Date(),
        };

        // Completed হলে final amount লাগবে
        if (nextStatus === "completed") {
            const numericAmount = Number(finalAmount);

            if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
                return res.status(400).send({
                    success: false,
                    message: "Final amount must be greater than 0",
                });
            }

            updateDoc.finalAmount = numericAmount;
        }

        await bookingsCollection.updateOne(
            {
                _id: new ObjectId(id),
                technicianEmail: req.user.email,
            },
            {
                $set: updateDoc,
            }
        );

        const updatedBooking = await bookingsCollection.findOne({
            _id: new ObjectId(id),
            technicianEmail: req.user.email,
        });

        res.status(200).send({
            success: true,
            message: `Job marked as ${nextStatus}`,
            booking: updatedBooking,
        });

    } catch (error) {
        console.error("Update booking status error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to update booking status",
        });
    }
});


// =====================================
// 7. ADMIN APIs
// =====================================

// Admin: Get All Users
app.get("/users", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const result = await usersCollection.find({}).toArray();

        res.send(result);

    } catch (error) {
        console.error("Get users error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch users",
        });
    }
});

// Admin: Get All Services
app.get("/admin/services", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const result = await servicesCollection
            .find({})
            .sort({ createdAt: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get admin services error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch services",
        });
    }
});

// Admin: Approve or Reject Service
app.patch("/admin/services/:id/status", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const id = req.params.id;
        const { approvalStatus } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid service ID",
            });
        }

        if (!["approved", "rejected"].includes(approvalStatus)) {
            return res.status(400).send({
                success: false,
                message: "Invalid approval status",
            });
        }

        const result = await servicesCollection.updateOne(
            {
                _id: new ObjectId(id),
            },
            {
                $set: {
                    approvalStatus: approvalStatus,
                    updatedAt: new Date(),
                },
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                success: false,
                message: "Service not found",
            });
        }

        res.send({
            success: true,
            message: `Service ${approvalStatus} successfully`,
        });

    } catch (error) {
        console.error("Update service approval error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to update service approval",
        });
    }
});

// Admin: Get All Bookings
app.get("/admin/bookings", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const result = await bookingsCollection
            .find({})
            .sort({ createdAt: -1 })
            .toArray();

        res.send(result);

    } catch (error) {
        console.error("Get admin bookings error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to fetch bookings",
        });
    }
});

// Admin: Update User Role
// Admin নিজের Role নিজে পরিবর্তন করতে পারবে না
app.patch("/admin/users/:id/role", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const id = req.params.id;
        const { role: nextRole } = req.body;

        const allowedRoles = ["customer", "technician", "admin"];

        if (!allowedRoles.includes(nextRole)) {
            return res.status(400).send({
                success: false,
                message: "Invalid role. Must be customer, technician, or admin",
            });
        }

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                success: false,
                message: "Invalid user ID",
            });
        }

        const targetUser = await usersCollection.findOne({
            _id: new ObjectId(id),
        });

        if (!targetUser) {
            return res.status(404).send({
                success: false,
                message: "User not found",
            });
        }

        // Admin নিজের role পরিবর্তন করতে পারবে না
        if (
            targetUser.email &&
            targetUser.email.toLowerCase() === req.user.email.toLowerCase()
        ) {
            return res.status(403).send({
                success: false,
                message: "You cannot change your own role",
            });
        }

        await usersCollection.updateOne(
            {
                _id: new ObjectId(id),
            },
            {
                $set: {
                    role: nextRole,
                    updatedAt: new Date(),
                },
            }
        );

        res.status(200).send({
            success: true,
            message: `User role updated to ${nextRole}`,
        });

    } catch (error) {
        console.error("Update user role error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to update user role",
        });
    }
});

// =====================================
// 8. COMMON PROFILE API
// =====================================

// Customer / Technician / Admin
// Logged-in User নিজের Profile Update করতে পারবে
app.patch("/users/profile", verifyToken, async (req, res) => {
    try {
        const { name, image } = req.body;

        if (!name || !String(name).trim()) {
            return res.status(400).send({
                success: false,
                message: "Name is required",
            });
        }

        const updateDoc = {
            name: String(name).trim(),
            updatedAt: new Date(),
        };

        if (typeof image === "string") {
            updateDoc.image = image.trim();
        }

        // Token থেকে পাওয়া email দিয়ে নিজের profile update
        const result = await usersCollection.updateOne(
            {
                email: req.user.email,
            },
            {
                $set: updateDoc,
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                success: false,
                message: "User not found",
            });
        }

        const updatedUser = await usersCollection.findOne({
            email: req.user.email,
        });

        res.status(200).send({
            success: true,
            message: "Profile updated successfully",
            user: updatedUser,
        });

    } catch (error) {
        console.error("Update profile error:", error);

        res.status(500).send({
            success: false,
            message: "Failed to update profile",
        });
    }
});

// =====================================
// 9. START SERVER
// =====================================

app.listen(port, () => {
    console.log(`FixMate Server running on port ${port}`);
});

export default app;

