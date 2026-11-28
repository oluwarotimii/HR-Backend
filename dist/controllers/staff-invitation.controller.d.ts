import { Request, Response } from 'express';
export declare function createSingleInvitation(firstName: string, lastName: string, personalEmail: string, phone: string | undefined, roleId: number, branchId: number | undefined, departmentId: number | undefined, adminId: number | undefined): Promise<{
    success: true;
    data: any;
} | {
    success: false;
    message: string;
    code?: string;
}>;
export declare const bulkInviteStaff: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const inviteStaffMember: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getAvailableRoles: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getAvailableBranches: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getAvailableDepartments: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getAllInvitations: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getPendingInvitations: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const resendInvitation: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const cancelInvitation: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const acceptInvitation: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const acceptInvitationLink: (req: Request, res: Response) => Promise<void>;
export declare const declineInvitation: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getInvitationStats: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
//# sourceMappingURL=staff-invitation.controller.d.ts.map