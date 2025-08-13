import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { Server } from 'socket.io';
import dotenv from 'dotenv';
import passport from './config/passport.js';

import connectDB from './config/database.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import skillRoutes from './routes/skills.js';
import requestRoutes from './routes/requests.js';
import messageRoutes from './routes/messages.js';
import reviewRoutes from './routes/reviews.js';
import notificationRoutes from './routes/notifications.js';
import uploadRoutes from './routes/upload.js';
import { authenticateSocket } from './middleware/auth.js';

dotenv.config();

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
    methods: ["GET", "POST"]
  }
});

// Connect to MongoDB
connectDB();

// Initialize Passport
app.use(passport.initialize());

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:5173",
  credentials: true
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  message: 'Too many requests from this IP, please try again later.'
});
app.use('/api/', limiter);

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/skills', skillRoutes);
app.use('/api/requests', requestRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/upload', uploadRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', message: 'SkillSwap API is running' });
});

// Socket.io connection handling
io.use(authenticateSocket);

// Store active calls and user sockets
const activeCalls = new Map();
const userSockets = new Map();

io.on('connection', (socket) => {
  console.log(`User ${socket.userId} connected`);
  
  // Store user socket mapping
  userSockets.set(socket.userId, socket.id);
  
  // Join user to their personal room
  socket.join(`user_${socket.userId}`);
  
  // Handle joining chat rooms
  socket.on('join_chat', (requestId) => {
    socket.join(`chat_${requestId}`);
    console.log(`User ${socket.userId} joined chat ${requestId}`);
  });
  
  // Handle leaving chat rooms
  socket.on('leave_chat', (requestId) => {
    socket.leave(`chat_${requestId}`);
    console.log(`User ${socket.userId} left chat ${requestId}`);
  });
  
  // Handle sending messages
  socket.on('send_message', async (data) => {
    try {
      const { requestId, receiverId, content, messageType = 'text', attachment } = data;
      
      // Save message to database
      const Message = (await import('./models/Message.js')).default;
      const newMessage = new Message({
        senderId: socket.userId,
        receiverId,
        requestId,
        content,
        messageType,
        attachment,
        timestamp: new Date()
      });
      
      await newMessage.save();
      await newMessage.populate('senderId', 'name avatar');
      
      // Emit to chat room
      io.to(`chat_${requestId}`).emit('new_message', newMessage);
      
      // Send notification to receiver
      io.to(`user_${receiverId}`).emit('notification', {
        type: 'message',
        message: `New message from ${socket.user.name}`,
        data: { requestId, senderId: socket.userId }
      });
      
    } catch (error) {
      console.error('Error sending message:', error);
      socket.emit('error', { message: 'Failed to send message' });
    }
  });
  
  // Handle typing indicators
  socket.on('typing', (data) => {
    socket.to(`chat_${data.requestId}`).emit('user_typing', {
      userId: socket.userId,
      name: socket.user.name
    });
  });
  
  socket.on('stop_typing', (data) => {
    socket.to(`chat_${data.requestId}`).emit('user_stop_typing', {
      userId: socket.userId
    });
  });

  // WebRTC Signaling for Video/Audio Calls
 // In backend/server.js, update the call_user handler:
socket.on('call_user', (data) => {
  const { targetUserId, callType, requestId, callId } = data;
  const targetSocketId = userSockets.get(targetUserId);
  
  if (targetSocketId) {
    const finalCallId = callId || `${socket.userId}_${targetUserId}_${Date.now()}`;
    activeCalls.set(finalCallId, {
      caller: socket.userId,
      callee: targetUserId,
      callType,
      requestId,
      status: 'ringing'
    });
    
    io.to(targetSocketId).emit('incoming_call', {
      callId: finalCallId,
      callerId: socket.userId,
      callerName: socket.user.name,
      callerAvatar: socket.user.avatar,
      callType,
      requestId
    });
  } else {
    socket.emit('call_failed', { message: 'User is not online' });
  }
});


socket.on('answer_call', (data) => {
  const { callId, accepted } = data;
  const call = activeCalls.get(callId);
  
  if (call) {
    const callerSocketId = userSockets.get(call.caller);
    
    if (accepted) {
      call.status = 'connected';
      activeCalls.set(callId, call);
      
      if (callerSocketId) {
        io.to(callerSocketId).emit('call_answered', { callId, accepted: true });
      }
    } else {
      activeCalls.delete(callId);
      if (callerSocketId) {
        io.to(callerSocketId).emit('call_answered', { callId, accepted: false });
      }
    }
  }
});


  socket.on('end_call', (data) => {
  const { callId } = data;
  const call = activeCalls.get(callId);
  
  if (call) {
    const otherUserId = call.caller === socket.userId ? call.callee : call.caller;
    const otherSocketId = userSockets.get(otherUserId);
    
    // Notify the other user
    if (otherSocketId) {
      io.to(otherSocketId).emit('call_ended', { callId });
    }
    
    // Also notify the caller (in case they ended the call)
    const callerSocketId = userSockets.get(call.caller);
    if (callerSocketId && callerSocketId !== socket.id) {
      io.to(callerSocketId).emit('call_ended', { callId });
    }
    
    activeCalls.delete(callId);
  }
});


// WebRTC signaling
socket.on('webrtc_offer', (data) => {
  const { targetUserId, offer, callId } = data;
  const targetSocketId = userSockets.get(targetUserId);
  
  if (targetSocketId) {
    io.to(targetSocketId).emit('webrtc_offer', {
      offer,
      callId,
      senderId: socket.userId
    });
  }
});

socket.on('webrtc_answer', (data) => {
  const { targetUserId, answer, callId } = data;
  const targetSocketId = userSockets.get(targetUserId);
  
  if (targetSocketId) {
    io.to(targetSocketId).emit('webrtc_answer', {
      answer,
      callId,
      senderId: socket.userId
    });
  }
});

socket.on('webrtc_ice_candidate', (data) => {
  const { targetUserId, candidate, callId } = data;
  const targetSocketId = userSockets.get(targetUserId);
  
  if (targetSocketId) {
    io.to(targetSocketId).emit('webrtc_ice_candidate', {
      candidate,
      callId,
      senderId: socket.userId
    });
  }
});

  
  socket.on('disconnect', () => {
    console.log(`User ${socket.userId} disconnected`);
    userSockets.delete(socket.userId);
    
    // End any active calls
    for (const [callId, call] of activeCalls.entries()) {
      if (call.caller === socket.userId || call.callee === socket.userId) {
        const otherUserId = call.caller === socket.userId ? call.callee : call.caller;
        const otherSocketId = userSockets.get(otherUserId);
        
        if (otherSocketId) {
          io.to(otherSocketId).emit('call_ended', { callId });
        }
        
        activeCalls.delete(callId);
      }
    }
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ 
    message: 'Something went wrong!',
    error: process.env.NODE_ENV === 'development' ? err.message : {}
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

export { io };