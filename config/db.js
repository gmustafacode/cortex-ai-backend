import mongoose from "mongoose";

const cached = (globalThis._cortexMongoose = globalThis._cortexMongoose || { conn: null, promise: null });

const connectDB = async () => {
    const uri = process.env.MONGO_URI?.trim();
    if (!uri) {
        throw new Error("MONGO_URI is not configured");
    }

    if (cached.conn && mongoose.connection.readyState === 1) {
        return cached.conn;
    }

    if (!cached.promise) {
        cached.promise = mongoose
            .connect(uri, {
                serverSelectionTimeoutMS: 10000,
                maxPoolSize: 10,
            })
            .then((conn) => {
                console.log(`[MongoDB] Connected: ${conn.connection.host}/${conn.connection.name}`);
                return conn;
            })
            .catch((err) => {
                cached.promise = null;
                throw err;
            });
    }

    cached.conn = await cached.promise;
    return cached.conn;
};

export default connectDB;
