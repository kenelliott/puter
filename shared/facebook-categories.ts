import { z } from 'zod'

// English Item for sale choices from the saved Marketplace page. Vehicles and property use separate forms.
export const facebookCategories = {
  'Home & Garden': ['Tools', 'Furniture', 'Household', 'Garden', 'Appliances'],
  Entertainment: ['Video Games', 'Books, Movies & Music'],
  'Clothing & Accessories': ['Bags & Luggage', "Women's clothing & shoes", "Men's clothing & shoes", 'Jewelry & Accessories'],
  Family: ['Health & beauty', 'Pet Supplies', 'Baby & kids', 'Toys & Games'],
  Electronics: ['Electronics & computers', 'Mobile phones'],
  Hobbies: ['Bicycles', 'Arts & Crafts', 'Sports & Outdoors', 'Auto parts', 'Musical Instruments', 'Antiques & Collectibles'],
  Classifieds: ['Garage Sale', 'Miscellaneous'],
} as const

export const facebookCategory = z.enum(Object.values(facebookCategories).flat())
export const draftFacebookCategory = z.enum(['', ...facebookCategory.options])

/** Suggest a choice for offline samples and drafts predating the Marketplace field. */
export function suggestFacebookCategory(product: string): z.infer<typeof draftFacebookCategory> {
  const type = product.trim().toLowerCase()
  switch (type) {
    case 'mixer':
    case 'stand mixer':
    case 'kitchen mixer':
    case 'food processor':
    case 'blender': return 'Appliances'
    case 'headphones':
    case 'camera':
    case 'digital camera':
    case 'laptop': return 'Electronics & computers'
    case 'smartphone': return 'Mobile phones'
    default: return facebookCategory.options.find(option => option.toLowerCase() === type) ?? ''
  }
}
