import { z } from 'zod'
export default z.object({
  id: z.string(),
  tags: z.array(z.string()).min(3).max(3),
  pair: z.tuple([z.string(), z.number()]),
  createdAt: z.date(),
  items: z
    .array(z.object({ sku: z.string(), price: z.number() }))
    .min(2)
    .max(2),
})
