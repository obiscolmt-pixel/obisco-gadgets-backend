import mongoose from "mongoose";

const usedReferenceSchema = new mongoose.Schema(
  { reference: { type: String, required: true, unique: true } },
  { timestamps: true }
);

export default mongoose.models.UsedReference ||
  mongoose.model("UsedReference", usedReferenceSchema);