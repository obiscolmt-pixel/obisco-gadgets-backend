import jwt from "jsonwebtoken";

export const getUserId = (req) => {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return null;
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return decoded.id || decoded._id || decoded.userId || null;
  } catch {
    return null;
  }
};

export const requireUser = (req, res, next) => {
  const id = getUserId(req);
  if (!id) return res.status(401).json({ message: "Login required" });
  req.userId = id;
  next();
};

export const requireAdmin = (req, res, next) => {
  const pw = req.headers["x-admin-password"];
  if (!process.env.ADMIN_PASSWORD || pw !== process.env.ADMIN_PASSWORD) {
    return res.status(403).json({ message: "Admin only" });
  }
  next();
};