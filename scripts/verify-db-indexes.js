import "dotenv/config";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import mongoose from "mongoose";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const modelsDir = path.resolve(__dirname, "../models");

export async function verifyAllDatabaseSchemas({ syncLive = false } = {}) {
    const modelFiles = fs.readdirSync(modelsDir).filter((f) => f.endsWith(".model.js")).sort();
    const report = [];

    for (const file of modelFiles) {
        const mod = await import(pathToFileURL(path.join(modelsDir, file)).href);
        const model = mod.default;
        if (!model || !model.schema) {
            throw new Error(`Model file ${file} did not export a default Mongoose model with schema.`);
        }
        const schemaIndexes = model.schema.indexes();
        report.push({
            file,
            modelName: model.modelName,
            collectionName: model.collection.collectionName,
            schemaIndexCount: schemaIndexes.length,
            pathsCount: Object.keys(model.schema.paths).length,
        });
    }

    if (syncLive) {
        if (!process.env.MONGO_URI) {
            throw new Error("--sync specified without MONGO_URI set.");
        }
        await mongoose.connect(process.env.MONGO_URI);
        for (const name of mongoose.modelNames()) {
            await mongoose.model(name).syncIndexes({ background: true });
        }
        await mongoose.disconnect();
    }

    return {
        modelFilesCount: modelFiles.length,
        registeredModelsCount: mongoose.modelNames().length,
        report,
    };
}

if (process.argv[1] && process.argv[1].endsWith("verify-db-indexes.js")) {
    const syncLive = process.argv.includes("--sync");
    verifyAllDatabaseSchemas({ syncLive })
        .then((res) => {
            console.log(`[DB Verify] Verified ${res.modelFilesCount} model files (${res.registeredModelsCount} Mongoose schemas).`);
            process.exit(0);
        })
        .catch((err) => {
            console.error("[DB Verify Error]:", err.message);
            process.exit(1);
        });
}
