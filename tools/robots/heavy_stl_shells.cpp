// Label edge-connected shells of a little-endian binary STL.
#include <array>
#include <cstdint>
#include <cstdio>
#include <unordered_map>
#include <vector>
#include <algorithm>
#include <numeric>
using Point=std::array<float,3>;
struct Hash{
 size_t operator()(const Point& p)const{
  size_t h=0;
  for(float x:p) h=h*1000003+std::hash<float>{}(x);
  return h;
 }
};
int main(){
 char header[80];uint32_t count;
 if(!fread(header,80,1,stdin)||!fread(&count,4,1,stdin))return 1;
 std::vector<uint32_t> parent(count);
 std::iota(parent.begin(),parent.end(),0);
 auto root=[&](uint32_t i){
  while(parent[i]!=i)i=parent[i]=parent[parent[i]];
  return i;
 };
 std::unordered_map<Point,uint32_t,Hash> ids;
 std::unordered_map<uint64_t,uint32_t> edges;
 edges.reserve(count*2);
 for(uint32_t i=0;i<count;i++){
  Point normal,p[3];uint16_t attr;
  if(!fread(&normal,12,1,stdin)||!fread(p,36,1,stdin)||!fread(&attr,2,1,stdin))return 1;
  uint32_t v[3];
  for(int j=0;j<3;j++)v[j]=ids.emplace(p[j],ids.size()).first->second;
  for(int j=0;j<3;j++){
   auto [a,b]=std::minmax(v[j],v[(j+1)%3]);
   auto [it,fresh]=edges.emplace((uint64_t(a)<<32)|b,i);
   if(!fresh)parent[root(i)]=root(it->second);
  }
 }
 for(uint32_t i=0;i<count;i++)parent[i]=root(i);
 return fwrite(parent.data(),4,count,stdout)!=count;
}
