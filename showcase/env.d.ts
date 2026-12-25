declare module '*.webp' {
  const url: string;
  export default url;
}

declare module 'virtual:shaders' {
  const shaders:{ vertex:string; fragment:string; sky:string };
  export default shaders;
}

declare module 'virtual:venue' {
  const venue: {
    catalog: import('../src/types').InventoryItem[];
    network: import('../src/types').Network;
    manual: {title:string; chunks:{page:number; text:string}[]};
  };
  export default venue;
}
