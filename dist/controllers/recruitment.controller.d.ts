import { Request, Response } from 'express';
export declare const getPipelineStages: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const createPipelineStage: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const listOpeningApplications: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const createSourcedApplication: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const changeApplicationStage: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getApplicationDetails: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const addInterviewNote: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const sendCandidateEmail: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const hireCandidate: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const downloadCandidateResume: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getPublicOpenings: (_req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const getPublicOpening: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
export declare const submitPublicApplication: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
//# sourceMappingURL=recruitment.controller.d.ts.map