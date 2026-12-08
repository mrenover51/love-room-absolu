export async function* readPages<T>(load: (from:number,to:number)=>PromiseLike<{data:T[]|null;error:unknown}>, pageSize=500) {
  for(let offset=0;;offset+=pageSize){
    const {data,error}=await load(offset,offset+pageSize-1);
    if(error)throw new Error("PAGINATED_READ_FAILED",{cause:error});
    if(!data?.length)return;
    yield data;
    if(data.length<pageSize)return;
  }
}
