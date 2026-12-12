const PRODUCTS_WITH_MEDIA_QUERY = `#graphql
  query ProductsWithMedia($after: String) {
    products(first: 25, after: $after) {
      nodes {
        id
        title
        handle
        productType
        tags
        media(first: 50, query: "media_type:IMAGE") {
          nodes { id }
          pageInfo { hasNextPage }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const PRODUCT_VARIANTS_QUERY = `#graphql
  query ProductVariantsForMedia($id: ID!) {
    product(id: $id) {
      variants(first: 100) {
        nodes {
          title
          sku
          media(first: 20) { nodes { id } }
        }
        pageInfo { hasNextPage }
      }
    }
  }
`;

async function graphqlData(admin, query, variables) {
  const response = await admin.graphql(query, { variables });
  const payload = await response.json();
  if (payload.errors?.length) {
    throw new Error(payload.errors.map((error) => error.message).join("；"));
  }
  return payload.data;
}

export function productFamilyFromShopify(product) {
  const value = `${product?.title || ""} ${product?.productType || ""} ${(product?.tags || []).join(" ")} ${product?.handle || ""}`.toLowerCase();
  if (/range.?hood/.test(value)) return "rv_range_hood";
  if (/stove|oven|cooktop/.test(value)) return "rv_stove_oven";
  if (/furnace|propane heater|rv heater/.test(value)) return "rv_furnace";
  if (/air.?condition|\bac\b|instacool/.test(value)) return "rv_air_conditioner";
  if (/water.?heater|instashower|hybridshower/.test(value)) return "rv_tankless_water_heater";
  return "";
}

export function matchProductMedia(images, products, complete = true) {
  const matches = new Map();
  for (const product of products) {
    for (const media of product.media?.nodes || []) {
      if (!matches.has(media.id)) matches.set(media.id, []);
      matches.get(media.id).push(product);
    }
  }
  return images.map((image) => {
    const candidates = matches.get(image.id) || [];
    if (candidates.length !== 1) {
      return { ...image, product: null, productMatch: candidates.length > 1 ? "multiple" : complete ? "none" : "unknown" };
    }
    const product = candidates[0];
    return {
      ...image,
      productMatch: "exact",
      product: {
        id: product.id,
        title: product.title,
        handle: product.handle,
        productType: product.productType,
        tags: product.tags,
        family: productFamilyFromShopify(product),
      },
    };
  });
}

export async function attachProductContext(admin, images) {
  if (!images.length) return images;
  const products = [];
  let after = null;
  let complete = true;
  for (let page = 0; page < 20; page += 1) {
    const data = await graphqlData(admin, PRODUCTS_WITH_MEDIA_QUERY, { after });
    const connection = data.products;
    products.push(...(connection?.nodes || []));
    if (connection?.nodes?.some((product) => product.media?.pageInfo?.hasNextPage)) complete = false;
    if (!connection?.pageInfo?.hasNextPage) break;
    after = connection.pageInfo.endCursor;
    if (!after || page === 19) { complete = false; break; }
  }
  const matched = matchProductMedia(images, products, complete);
  const ids = [...new Set(matched.filter((image) => image.product).map((image) => image.product.id))];
  const variantResults = await Promise.all(ids.map(async (id) => {
    const data = await graphqlData(admin, PRODUCT_VARIANTS_QUERY, { id });
    return [id, data.product?.variants];
  }));
  const variantsByProduct = new Map(variantResults);
  return matched.map((image) => {
    if (!image.product) return image;
    const connection = variantsByProduct.get(image.product.id);
    const variants = connection?.nodes || [];
    const mediaVariants = variants.filter((variant) => variant.media?.nodes?.some((media) => media.id === image.id));
    const chosen = mediaVariants.length === 1 ? mediaVariants[0] : variants.length === 1 ? variants[0] : null;
    return {
      ...image,
      product: {
        ...image.product,
        sku: chosen?.sku || "",
        variantTitle: chosen?.title && chosen.title !== "Default Title" ? chosen.title : "",
        variantAmbiguous: mediaVariants.length > 1 || (connection?.pageInfo?.hasNextPage && !mediaVariants.length),
      },
    };
  });
}
