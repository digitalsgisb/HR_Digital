// Shared includes keep linked HOD details live wherever email routing is used.
export const hodEmployeeSelect = { id:true,employeeId:true,name:true,email:true,status:true } as const;
const withHod = { hodEmployee:{select:hodEmployeeSelect} } as const;
// A HOD's own review goes up the "reports to" chain. Five levels covers any real reporting line here;
// a longer chain stops at the fifth and HR sees the usual missing-HOD warning.
export const departmentWithHod = { include:{...withHod,parent:{include:{...withHod,parent:{include:{...withHod,parent:{include:{...withHod,parent:{include:{...withHod,parent:{include:withHod}}}}}}}}}} } as const;
