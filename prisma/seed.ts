import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const houses = [
    { slug: "lyubov", name: "Любовь", capacity: 2 },
    { slug: "nadezhda", name: "Надежда", capacity: 4 },
    { slug: "vera", name: "Вера", capacity: 4 }
  ];

  for (const house of houses) {
    await prisma.house.upsert({
      where: { slug: house.slug },
      update: { name: house.name, capacity: house.capacity },
      create: house
    });
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
