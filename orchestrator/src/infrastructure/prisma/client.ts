import prismaClient from "@prisma/client";

const { PrismaClient } = prismaClient;

export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
});
